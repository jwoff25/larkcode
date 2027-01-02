import {
  answerReviewItem,
  CATEGORY_NAMES,
  currentChunk,
  decideReviewItem,
  EDIT_CATEGORIES,
  LarkCodeError,
  nextStepHint,
  pendingItems,
  type ReconcileEvent,
  type ReviewAnswer,
} from "@larkcode/core";
import { msg, t, textOf } from "@larkcode/i18n";
import { assertNever, chunkName, EditCategorySchema, type Plan, type Review, type ReviewItem } from "@larkcode/schema";
import { openStore, providersFor } from "./command-utils.js";
import type { Io } from "./io.js";

const usage = () =>
  t`review takes no arguments (show the review), accept <n>, reject <n>, or answer <n> <kind or your own words>, where kind is one of ${EDIT_CATEGORIES.join(", ")}`;

const WHAT = { fix: msg("fix"), completion: msg("completion") } as const;

/**
 * `larkcode review` shows the review of the user's edits; `review accept <n>` / `review reject <n>` decide on a
 * proposed fix or completion; `review answer <n> <kind>` answers a question about what an edit is, and
 * `review answer <n> <words...>` answers it in the user's own words. In the current directory.
 */
export async function reviewCommand(args: string[], io: Io): Promise<number> {
  const [action, numberText, kind, ...extra] = args;
  const root = io.cwd;
  const store = await openStore(root, io);
  if (action === undefined) {
    const cursor = await store.readCursor();
    if (cursor.phase !== "RECONCILE") {
      throw new LarkCodeError(
        t`There is no review open: the session is at ${cursor.phase}. ${nextStepHint(cursor.phase)}`,
      );
    }
    const plan = await store.readPlan();
    const { planChunk } = currentChunk(plan, cursor);
    printReview(await store.readReview(planChunk.id), plan, io);
    return 0;
  }
  const itemNumber = parseItemNumber(numberText);
  let review: Review;
  switch (action) {
    case "accept":
    case "reject":
      if (kind !== undefined) throw new LarkCodeError(usage());
      review = await decideReviewItem(root, itemNumber, action, { signal: io.signal });
      io.out(
        action === "accept" ? t`Applied item ${itemNumber} to your files.` : t`Kept your code for item ${itemNumber}.`,
      );
      break;
    case "answer": {
      const answer = parseAnswer([kind, ...extra]);
      const providerFor = await providersFor(store, io);
      review = await answerReviewItem(root, itemNumber, answer, {
        providerFor,
        env: io.env,
        onProgress: (event) => printReconcileProgress(event, io),
        signal: io.signal,
      });
      io.out(
        typeof answer === "string"
          ? t`Item ${itemNumber} is ${textOf(CATEGORY_NAMES[answer])}.`
          : t`Recorded your answer for item ${itemNumber}.`,
      );
      break;
    }
    default:
      throw new LarkCodeError(usage());
  }
  printReview(review, await store.readPlan(), io);
  return 0;
}

/**
 * Prints the review: every item, what LarkCode will do with it, and what still needs the user. `approved` is set
 * when the chunk was approved along with the review, so there is no approve step left to point at.
 */
export function printReview(
  review: Review,
  plan: Pick<Plan, "chunks">,
  io: Io,
  options: { approved?: boolean } = {},
): void {
  io.out("");
  io.out(t`LarkCode reviewed your edits to "${chunkName(plan, review.chunkId)}":`);
  review.items.forEach((item, i) => {
    printItem(i + 1, item, review, plan, io);
  });
  const pending = pendingItems(review);
  io.out("");
  if (pending.length === 0) {
    io.out(
      options.approved
        ? t`Nothing in the review needs you.`
        : t`Nothing in the review needs you. Run "larkcode approve" to approve the chunk.`,
    );
    return;
  }
  io.out(
    t`${pending.length} item${pending.length === 1 ? t` needs` : t`s need`} you before the chunk can be approved.`,
  );
}

function printItem(number: number, item: ReviewItem, review: Review, plan: Pick<Plan, "chunks">, io: Io): void {
  const files = [...new Set(review.hunks.filter((h) => item.hunks.includes(h.id)).map((h) => h.file))].join(", ");
  io.out("");
  io.out(`${number}. ${item.summary} (${files})`);
  switch (item.category) {
    case "style":
      io.out(t`   Style preference. Added to the project's conventions.md on approval: ${item.convention}`);
      return;
    case "direction-change":
      io.out(t`   Change of direction. Added to the HLD's decisions log on approval: ${item.specChange}`);
      io.out(t`   After approval, LarkCode re-plans the later chunks that depend on it.`);
      return;
    case "early-work":
      io.out(
        item.completeness === "full"
          ? t`   Work from "${chunkName(plan, item.chunkId)}", done in full: that chunk will be skipped.`
          : t`   Part of "${chunkName(plan, item.chunkId)}", done early: that chunk will be rewritten to build on it.`,
      );
      return;
    case "bug":
      io.out(t`   Possible bug: ${item.problem}`);
      printProposal(number, "fix", item.fix, item.fixProblem, item.decision, io);
      return;
    case "partial":
      io.out(t`   Unfinished: ${item.missing}`);
      printProposal(number, "completion", item.completion, item.completionProblem, item.decision, io);
      return;
    case "ambiguous":
      io.out(t`   Question: ${item.question}`);
      for (const hunk of review.hunks.filter((h) => item.hunks.includes(h.id))) io.out(indent(hunk.patch.trimEnd()));
      io.out(t`   Answer with: larkcode review answer ${number} <${EDIT_CATEGORIES.join("|")}|your own words>`);
      return;
    default:
      assertNever(item);
  }
}

function printProposal(
  number: number,
  what: "fix" | "completion",
  proposal: Extract<ReviewItem, { category: "bug" }>["fix"],
  problem: string | undefined,
  decision: "pending" | "accepted" | "rejected",
  io: Io,
): void {
  if (decision !== "pending") {
    io.out(t`   You ${decision === "accepted" ? t`accepted` : t`rejected`} the ${textOf(WHAT[what])}.`);
    return;
  }
  if (!proposal) {
    io.out(t`   No ${textOf(WHAT[what])} to offer: ${problem ?? t`none was written.`}`);
    io.out(t`   Fix it yourself if you like, then: larkcode review reject ${number}`);
    return;
  }
  io.out(t`   Proposed ${textOf(WHAT[what])} (builds; not applied unless you accept it):`);
  for (const change of proposal.changes) io.out(indent(change.patch.trimEnd()));
  io.out(t`   larkcode review accept ${number}   or   larkcode review reject ${number} (keep your code)`);
}

/** Prints progress while edits are reviewed. */
export function printReconcileProgress(event: ReconcileEvent, io: Io): void {
  switch (event.type) {
    case "edits-classifying":
      io.out(
        t`You edited the chunk. Reviewing your edits (${event.hunkCount} change${event.hunkCount === 1 ? "" : "s"})...`,
      );
      return;
    case "fix-checking":
      io.out(t`  Building the proposed fix for item ${event.item}...`);
      return;
    case "completion-writing":
      io.out(t`  Writing a completion for item ${event.item}...`);
      return;
    case "chunk-rewriting":
      if (event.round > 1) io.out(t`  Rewriting (attempt ${event.round})...`);
      return;
    case "chunk-building":
      io.out(t`  Building...`);
      return;
    case "chunk-rewrite-failed":
      for (const issue of event.issues) io.out(`  ${issue.split("\n")[0] ?? ""}`);
      return;
    case "chunk-oversize":
      // The line budget is the chunker's guidance only; the user doesn't need to hear about it.
      return;
    case "chunk-unused-support":
    case "chunk-unwired":
    case "chunk-preexisting-failure":
    case "chunk-unchecked":
    case "fix-not-the-code":
      io.out(`  ${event.message}`);
      return;
    default:
      assertNever(event);
  }
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `     ${line}`)
    .join("\n");
}

function parseItemNumber(text: string | undefined): number {
  const number = Number(text);
  if (text === undefined || !/^\d+$/.test(text) || number < 1) throw new LarkCodeError(usage());
  return number;
}

/** A kind of edit when the words are exactly one, and otherwise the user's own words. */
function parseAnswer(words: readonly (string | undefined)[]): ReviewAnswer {
  const text = words
    .filter((word) => word !== undefined)
    .join(" ")
    .trim();
  if (text === "") throw new LarkCodeError(usage());
  const parsed = EditCategorySchema.safeParse(text);
  return parsed.success ? parsed.data : { text };
}
