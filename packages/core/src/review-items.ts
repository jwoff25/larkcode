import { t, textOf } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import {
  assertNever,
  type Chunk,
  type ClassifiedItem,
  type Config,
  chunkSettings,
  type Plan,
  type PlanChunk,
  type Proposal,
  type ReviewItem,
  type Role,
} from "@larkcode/schema";
import { logCheckRun } from "./call-log.js";
import { apiKeyEnvNames, CheckWorktree, describeFailure, scrubEnv } from "./checks.js";
import { type ChunkCodeEvent, rewriteChunk } from "./chunk-code.js";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { LarkCodeError } from "./errors.js";
import type { GitHelper } from "./git.js";
import type { SessionOptions } from "./phases.js";
import { CATEGORY_NAMES, type ReconcilerItem } from "./reconcile-prompt.js";
import type { HarnessStore } from "./store.js";

/** Below this confidence, LarkCode asks the user what an edit is instead of trusting the reconciler's guess. */
export const MIN_CONFIDENCE = 0.7;

/** Progress reported while edits are reviewed, for a client to show. */
export type ReconcileEvent =
  | { type: "edits-classifying"; hunkCount: number }
  | { type: "fix-checking"; item: number }
  | { type: "completion-writing"; item: number }
  | ChunkCodeEvent;

/** The models and environment a review of the user's edits needs. */
export interface ReconcileOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with. Anything that looks like a credential is removed first. */
  env: Readonly<Record<string, string | undefined>>;
  onProgress?: (event: ReconcileEvent) => void;
}

/** Everything about the chunk under review that classifying and processing edits needs. */
export interface ReviewContext {
  store: HarnessStore;
  git: GitHelper;
  plan: Plan;
  planChunk: PlanChunk;
  index: number;
  chunk: Chunk;
  editsSha: string;
  config: Config;
  spec: string;
  conventions: string;
  options: ReconcileOptions;
}

/**
 * Turns the reconciler's items into review items: fixes and completions are prepared and build-checked, and an item
 * the reconciler isn't sure of becomes a question (unless the user already said what it is).
 */
export async function processItems(
  context: ReviewContext,
  modelItems: readonly ReconcilerItem[],
  how: { trustCategory: boolean },
): Promise<ReviewItem[]> {
  const { git, config, options } = context;
  let worktree: CheckWorktree | undefined;
  const checkWorktree = (): CheckWorktree => {
    worktree ??= new CheckWorktree(git, {
      checks: config.checks,
      env: scrubEnv(options.env, apiKeyEnvNames(config)),
      signal: options.signal,
      onRun: logCheckRun(context.store),
    });
    return worktree;
  };
  try {
    const items: ReviewItem[] = [];
    for (const [i, modelItem] of modelItems.entries()) {
      items.push(await processItem(context, modelItem, { number: i + 1, checkWorktree, ...how }));
    }
    return items;
  } finally {
    await worktree?.dispose();
  }
}

async function processItem(
  context: ReviewContext,
  modelItem: ReconcilerItem,
  how: { number: number; checkWorktree: () => CheckWorktree; trustCategory: boolean },
): Promise<ReviewItem> {
  const { hunks, summary, confidence } = modelItem;
  if (modelItem.category === "ambiguous") {
    return { hunks, summary, confidence, category: "ambiguous", question: modelItem.question, guess: null };
  }
  const classified = await classifiedItem(context, modelItem, how);
  if (how.trustCategory || confidence >= MIN_CONFIDENCE) return classified;
  return {
    hunks,
    summary,
    confidence,
    category: "ambiguous",
    question: t`LarkCode thinks this is ${textOf(CATEGORY_NAMES[classified.category])}, but isn't sure. What is it?`,
    guess: classified,
  };
}

async function classifiedItem(
  context: ReviewContext,
  modelItem: Exclude<ReconcilerItem, { category: "ambiguous" }>,
  how: { number: number; checkWorktree: () => CheckWorktree },
): Promise<ClassifiedItem> {
  const { hunks, summary, confidence } = modelItem;
  const base = { hunks, summary, confidence };
  switch (modelItem.category) {
    case "style":
      return { ...base, category: "style", convention: modelItem.convention };
    case "direction-change":
      return { ...base, category: "direction-change", specChange: modelItem.specChange };
    case "early-work":
      return { ...base, category: "early-work", chunkId: modelItem.chunkId, completeness: modelItem.completeness };
    case "bug": {
      const result = modelItem.fix
        ? await checkedFix(context, modelItem.fix.files, how)
        : { proposal: null, problem: t`The reconciler couldn't propose a safe fix.` };
      return {
        ...base,
        category: "bug",
        problem: modelItem.problem,
        fix: result.proposal,
        ...(result.problem === undefined ? {} : { fixProblem: result.problem }),
        decision: "pending",
      };
    }
    case "partial": {
      const result = await completion(context, modelItem.missing, how);
      return {
        ...base,
        category: "partial",
        missing: modelItem.missing,
        completion: result.proposal,
        ...(result.problem === undefined ? {} : { completionProblem: result.problem }),
        decision: "pending",
      };
    }
    default:
      return assertNever(modelItem);
  }
}

type ProposalResult = { proposal: Proposal; problem?: undefined } | { proposal: null; problem: string };

/** Commits a proposed bug fix on the edits and checks it keeps to the line budget and still sets up and builds. */
async function checkedFix(
  context: ReviewContext,
  files: readonly { path: string; content: string }[],
  how: { number: number; checkWorktree: () => CheckWorktree },
): Promise<ProposalResult> {
  const { git, editsSha, planChunk, config, options } = context;
  const sha = await git.commitFiles({ base: editsSha, files, message: `LarkCode: fix for chunk ${planChunk.id}` });
  const proposal = await toProposal(git, editsSha, sha);
  if (!proposal) return { proposal: null, problem: t`The proposed fix didn't change anything.` };
  // A fix is offered on top of the user's code, so it gets the same line budget as a chunk.
  const changedLines = await git.changedLines(editsSha, sha);
  if (changedLines > config.budget.targetMax) {
    return {
      proposal: null,
      problem: t`The proposed fix changes ${changedLines} lines, over the budget of ${config.budget.targetMax}, so it isn't offered.`,
    };
  }
  options.onProgress?.({ type: "fix-checking", item: how.number });
  const outcome = await how.checkWorktree().run(sha, ["setup", "build"]);
  if (!outcome.ok) {
    return {
      proposal: null,
      problem: t`LarkCode's proposed fix didn't build, so it isn't offered. ${describeFailure(outcome)}`,
    };
  }
  return { proposal };
}

/** Has the chunker finish the chunk on top of the user's unfinished edits, in their style (budget and build checked). */
async function completion(
  context: ReviewContext,
  missing: string,
  how: { number: number; checkWorktree: () => CheckWorktree },
): Promise<ProposalResult> {
  const { git, editsSha, chunk, planChunk, config, spec, conventions, options } = context;
  options.onProgress?.({ type: "completion-writing", item: how.number });
  const [departures, files] = await Promise.all([
    git.diff(chunk.appliedSha, editsSha, PROJECT_PATHSPEC),
    Promise.all(
      planChunk.files.map(async (path) => ({
        path,
        current: await git.tryShowFile(editsSha, path),
        planned: await git.tryShowFile(chunk.appliedSha, path),
      })),
    ),
  ]);
  let sha: string;
  try {
    sha = await rewriteChunk({
      chunker: options.providerFor("chunker"),
      git,
      worktree: how.checkWorktree(),
      baseSha: editsSha,
      input: {
        spec,
        conventions,
        chunk: {
          ...planChunk,
          intent: `${planChunk.intent}\nThe user started this and left it unfinished. Still missing: ${missing}`,
        },
        files,
        departures,
        budget: config.budget,
      },
      loop: chunkSettings(config).loop,
      onProgress: (event) => options.onProgress?.(event),
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof LarkCodeError && !options.signal?.aborted) return { proposal: null, problem: err.message };
    throw err;
  }
  const proposal = await toProposal(git, editsSha, sha);
  return proposal
    ? { proposal }
    : { proposal: null, problem: t`The chunk already looks complete; there is nothing to add.` };
}

/** The proposal for commit `sha` on `editsSha`, or undefined when it changes nothing. */
export async function toProposal(git: GitHelper, editsSha: string, sha: string): Promise<Proposal | undefined> {
  const paths = await git.changedFiles(editsSha, sha, PROJECT_PATHSPEC);
  if (paths.length === 0) return undefined;
  const changes = await Promise.all(
    paths.map(async (file) => ({ file, patch: await git.diff(editsSha, sha, [file]) })),
  );
  return { sha, changes };
}
