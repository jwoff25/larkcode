import { resolve } from "node:path";
import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { Chunk, EditCategory, Plan, PlanChunk, Proposal, Review, ReviewItem } from "@larkcode/schema";
import { narrate, trackActivity } from "./activity.js";
import { applyChunk } from "./chunk-files.js";
import { currentChunk, PROJECT_PATHSPEC } from "./chunk-state.js";
import { LarkCodeError } from "./errors.js";
import { generatedDiffSummary, isGeneratedFile } from "./generated-files.js";
import { GitHelper } from "./git.js";
import { splitHunks } from "./hunks.js";
import { requirePhase, type SessionOptions } from "./phases.js";
import { assertNotReadOnly } from "./read-only.js";
import {
  CATEGORY_NAMES,
  EDIT_CATEGORIES,
  type OwnAnswer,
  type ReconcilerItem,
  reconcilePrompt,
} from "./reconcile-prompt.js";
import { processItems, type ReconcileOptions, type ReviewContext } from "./review-items.js";
import { runRole } from "./roles.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";

/**
 * Reviews the user's edits to the presented chunk: splits the diff from the chunk as presented to `editsSha` into
 * hunks, has the reconciler classify them, prepares a build-checked fix for each bug and a completion for each
 * unfinished change (both only offered, never written), and saves `chunks/NNN/review.json`.
 * @throws LarkCodeError when a model fails.
 */
export async function reviewEdits(options: {
  store: HarnessStore;
  git: GitHelper;
  plan: Plan;
  index: number;
  chunk: Chunk;
  editsSha: string;
  reconcile: ReconcileOptions;
}): Promise<Review> {
  const { store, git, plan, index, chunk, editsSha } = options;
  const planChunk = plan.chunks[index];
  if (!planChunk) throw new Error(`reviewEdits: no chunk at index ${index}`);
  const context = await loadContext({
    store,
    git,
    plan,
    planChunk,
    index,
    chunk,
    editsSha,
    options: options.reconcile,
  });
  const hunks = await trackActivity(t`Reading your edits`, async () => {
    const paths = await git.changedFiles(chunk.appliedSha, editsSha, PROJECT_PATHSPEC);
    narrate(
      t`You changed ${paths.length === 1 ? t`1 file` : t`${paths.length} files`} after the chunk was shown, so I'm checking what each edit means for the rest of the plan before moving on.`,
    );
    const diffs = await Promise.all(
      paths.map(async (file) => ({ file, patch: await git.diff(chunk.appliedSha, editsSha, [file]) })),
    );
    return splitHunks(diffs);
  });
  if (hunks.length === 0) throw new Error("reviewEdits: the edits have no hunks");
  context.options.onProgress?.({ type: "edits-classifying", hunkCount: hunks.length });
  const modelItems = await classify(context, hunks, {});
  const items = await processItems(context, modelItems, { trustCategory: false });
  const review: Review = { chunkId: chunk.id, appliedSha: chunk.appliedSha, editsSha, hunks, items };
  await store.writeReview(review);
  return review;
}

/** An answer to a question in the review: one of the kinds of edit, or the user's own words. */
export type ReviewAnswer = EditCategory | { text: string };

/**
 * Answers an open question in the review about item `itemNumber` (1-based): either the kind of edit it is, or the
 * user's own words. For a kind, uses the reconciler's guess when it matches, and otherwise asks the reconciler to
 * redo that item as that kind. For the user's own words, asks the reconciler to redo the item as they describe it;
 * when their words still don't say what the edit is, the item stays a question.
 * @throws LarkCodeError at the wrong phase, for an item that isn't a question, for a blank answer, or when a model
 * fails.
 */
export async function answerReviewItem(
  projectRoot: string,
  itemNumber: number,
  answer: ReviewAnswer,
  options: ReconcileOptions,
): Promise<Review> {
  if (typeof answer !== "string" && answer.text.trim() === "") {
    throw new LarkCodeError(t`Say what item ${itemNumber} is: the answer is blank.`);
  }
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`record a review answer`);
  const { context, review, item } = await openItem(projectRoot, itemNumber, options);
  if (item.category !== "ambiguous") {
    throw new LarkCodeError(
      t`Item ${itemNumber} isn't a question: LarkCode already classified it as ${item.category}.`,
    );
  }
  if (
    answer === "early-work" &&
    item.guess?.category !== "early-work" &&
    laterChunks(context.plan, context.index).length === 0
  ) {
    throw new LarkCodeError(
      t`Item ${itemNumber} can't be work from a later chunk: no chunk after ${context.planChunk.id} is still to do. Answer with another kind: ${EDIT_CATEGORIES.filter((c) => c !== "early-work").join(", ")}.`,
    );
  }
  const resolved =
    item.guess !== null && item.guess.category === answer
      ? item.guess
      : await redoItem(
          context,
          review.hunks.filter((h) => item.hunks.includes(h.id)),
          typeof answer === "string"
            ? { answer }
            : { ownAnswer: { question: item.question, text: answer.text.trim() } },
        );
  const updated = { ...review, items: review.items.map((it, i) => (i === itemNumber - 1 ? resolved : it)) };
  await context.store.writeReview(updated);
  return updated;
}

/** Has the reconciler classify one item's hunks again, as the user answered, trusting the category it returns. */
async function redoItem(
  context: ReviewContext,
  hunks: Review["hunks"],
  answered: { answer?: EditCategory; ownAnswer?: OwnAnswer },
): Promise<ReviewItem> {
  const [modelItem] = await classify(context, hunks, answered);
  if (!modelItem) throw new Error("answerReviewItem: the reconciler returned no item");
  const [processed] = await processItems(context, [modelItem], { trustCategory: true });
  if (!processed) throw new Error("answerReviewItem: no item was processed");
  return processed;
}

/**
 * Accepts or rejects what LarkCode proposed for item `itemNumber` (1-based): a bug fix or a completion. Accepting
 * writes the proposal's files, but only where they still read as they did when the edits were reviewed. Rejecting
 * keeps the user's code as it is.
 * @throws LarkCodeError at the wrong phase, for an item with nothing to decide, or when a file has changed since.
 */
export async function decideReviewItem(
  projectRoot: string,
  itemNumber: number,
  decision: "accept" | "reject",
  options: SessionOptions = {},
): Promise<Review> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`change a review item`);
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["RECONCILE"], t`decide on a review item`);
  const plan = await store.readPlan();
  const { planChunk } = currentChunk(plan, cursor);
  const review = await store.readReview(planChunk.id);
  const item = itemAt(review, itemNumber);
  if (item.category !== "bug" && item.category !== "partial") {
    throw new LarkCodeError(
      t`Item ${itemNumber} is ${textOf(CATEGORY_NAMES_WITH_QUESTION[item.category])}; there is nothing to accept or reject.`,
    );
  }
  if (item.decision !== "pending") {
    throw new LarkCodeError(
      t`Item ${itemNumber} is already ${item.decision === "accepted" ? t`accepted` : t`rejected`}.`,
    );
  }
  if (decision === "accept") {
    const proposal = item.category === "bug" ? item.fix : item.completion;
    if (!proposal) {
      throw new LarkCodeError(
        t`LarkCode has no change to offer for item ${itemNumber}. Fix it yourself if you like, then run "larkcode review reject ${itemNumber}" to go on.`,
      );
    }
    await applyProposal(root, new GitHelper(root, { signal: options.signal }), review.editsSha, proposal, itemNumber);
  }
  const decided: ReviewItem = { ...item, decision: decision === "accept" ? "accepted" : "rejected" };
  const updated = { ...review, items: review.items.map((it, i) => (i === itemNumber - 1 ? decided : it)) };
  await store.writeReview(updated);
  return updated;
}

const CATEGORY_NAMES_WITH_QUESTION: Readonly<Record<ReviewItem["category"], Message>> = {
  ...CATEGORY_NAMES,
  ambiguous: msg("a question"),
};

/** The 1-based item, or a LarkCodeError naming the valid numbers. */
function itemAt(review: Review, itemNumber: number): ReviewItem {
  const item = Number.isInteger(itemNumber) ? review.items[itemNumber - 1] : undefined;
  if (!item) {
    throw new LarkCodeError(
      t`There is no item ${itemNumber} in the review; items are numbered 1 to ${review.items.length}.`,
    );
  }
  return item;
}

async function openItem(
  projectRoot: string,
  itemNumber: number,
  options: ReconcileOptions,
): Promise<{ context: ReviewContext; review: Review; item: ReviewItem }> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["RECONCILE"], t`answer a review question`);
  const plan = await store.readPlan();
  const { planChunk, index } = currentChunk(plan, cursor);
  const [review, chunk] = await Promise.all([store.readReview(planChunk.id), store.readChunk(planChunk.id)]);
  const item = itemAt(review, itemNumber);
  const git = new GitHelper(root, { signal: options.signal });
  const context = await loadContext({ store, git, plan, planChunk, index, chunk, editsSha: review.editsSha, options });
  return { context, review, item };
}

async function loadContext(parts: Omit<ReviewContext, "config" | "spec" | "conventions">): Promise<ReviewContext> {
  const [config, spec, conventions] = await Promise.all([
    parts.store.readConfig(),
    parts.store.readText(HARNESS_FILES.spec),
    parts.store.readText(HARNESS_FILES.conventions),
  ]);
  return { ...parts, config, spec, conventions };
}

/** Chunks after the current one that the user hasn't already done. */
function laterChunks(plan: Plan, index: number): PlanChunk[] {
  return plan.chunks.slice(index + 1).filter((c) => c.status === "pending" || c.status === "partial");
}

async function classify(
  context: ReviewContext,
  hunks: Review["hunks"],
  answered: { answer?: EditCategory; ownAnswer?: OwnAnswer },
): Promise<ReconcilerItem[]> {
  const { answer, ownAnswer } = answered;
  const { git, plan, planChunk, index, chunk, editsSha, spec, conventions, options } = context;
  const later = laterChunks(plan, index);
  const files = [...new Set(hunks.map((h) => h.file))];
  const contents = await Promise.all(
    files.map(async (path) => ({ path, content: await git.tryShowFile(editsSha, path) })),
  );
  // Lockfiles, minified code and build output are named with their line counts, never read in full: they cost the
  // reviewer minutes and say nothing about what the user meant.
  const generated = new Set(contents.filter((f) => isGeneratedFile(f.path, f.content)).map((f) => f.path));
  const editedFiles = contents.filter((f) => !generated.has(f.path));
  if (generated.size > 0 && answer === undefined && ownAnswer === undefined) narrate(generatedNote([...generated]));
  const shownHunks = hunks.map((h) =>
    generated.has(h.file) ? { ...h, patch: generatedDiffSummary(h.file, h.patch) } : h,
  );
  const prompt = reconcilePrompt({
    hunks: shownHunks,
    editedFiles: contents,
    laterChunkIds: later.map((c) => c.id),
    answer,
    ownAnswer,
  });
  const { value } = await runRole(
    options.providerFor("reconciler"),
    prompt,
    {
      spec,
      conventions,
      chunk: planChunk,
      presented: chunk.changes.map((c) => c.patch),
      laterChunks: later,
      hunks: shownHunks,
      editedFiles,
      answer,
      ownAnswer,
    },
    { signal: options.signal },
  );
  return value.items;
}

async function applyProposal(
  root: string,
  git: GitHelper,
  editsSha: string,
  proposal: Proposal,
  itemNumber: number,
): Promise<void> {
  const conflict = await applyChunk(root, git, {
    baseSha: editsSha,
    appliedSha: proposal.sha,
    changes: proposal.changes,
  });
  if (conflict !== undefined) {
    throw new LarkCodeError(
      t`${conflict} has changed since your edits were reviewed, so LarkCode didn't apply item ${itemNumber}. Make the change by hand if you want it, then run "larkcode review reject ${itemNumber}".`,
    );
  }
}

/** The note that says which edited files are generated, so the reviewer gets their names instead of their contents. */
export function generatedNote(paths: readonly string[]): string {
  const shown = paths.length > 3 ? t`${paths.slice(0, 3).join(", ")} and ${paths.length - 3} more` : paths.join(", ");
  const verb = paths.length === 1 ? "is" : "are";
  return t`${shown} ${verb} generated (a lockfile, minified code or build output), so the reviewer only sees a one-line summary of ${paths.length === 1 ? "it" : "them"}.`;
}
