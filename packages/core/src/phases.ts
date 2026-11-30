import { assertNever, type ChunkId, type Config, type Cursor, manualTestMode, type Phase } from "@stepwise/schema";
import { StepwiseError } from "./errors.js";
import type { HarnessStore } from "./store.js";

/** Options shared by the session commands. */
export interface SessionOptions {
  /** Clock override for tests. */
  now?: () => Date;
  signal?: AbortSignal;
}

/**
 * Moves the session to `to`: writes `cursor.json` and appends a transition to `log.jsonl`. Returns the new cursor.
 * `attempt` resets, since it counts tries within one phase.
 */
export async function moveTo(
  store: HarnessStore,
  cursor: Cursor,
  to: Phase,
  options: { now: () => Date; chunkId?: ChunkId | null; approvedSha?: string | null },
): Promise<Cursor> {
  const next: Cursor = {
    phase: to,
    chunkId: options.chunkId === undefined ? cursor.chunkId : options.chunkId,
    approvedSha: options.approvedSha === undefined ? cursor.approvedSha : options.approvedSha,
    attempt: 0,
  };
  await store.writeCursor(next);
  const ts = options.now().toISOString();
  await store.appendLog({ ts, type: "transition", from: cursor.phase, to, chunkId: next.chunkId });
  return next;
}

/** Where a freshly presented chunk waits: its quiz first, then its manual tests, then the user's decision. */
export function phaseAfterPresent(config: Config): Extract<Phase, "QUIZ" | "VERIFY" | "AWAIT_DECISION"> {
  return config.quiz.mode === "off" ? phaseAfterQuiz(config) : "QUIZ";
}

/** Where a chunk goes once its quiz is passed or skipped: its manual tests when they are on, else the decision. */
export function phaseAfterQuiz(config: Config): Extract<Phase, "VERIFY" | "AWAIT_DECISION"> {
  return manualTestMode(config) === "off" ? "AWAIT_DECISION" : "VERIFY";
}

/**
 * Throws a `StepwiseError` naming the current phase and the next step unless the session is in one of `allowed`.
 * `action` completes "Can't ... now", such as "write a spec".
 */
export function requirePhase(cursor: Cursor, allowed: readonly Phase[], action: string): void {
  if (allowed.includes(cursor.phase)) return;
  throw new StepwiseError(`Can't ${action} now: the session is at ${cursor.phase}. ${nextStepHint(cursor.phase)}`);
}

/** What the user should do next in `phase`, as one sentence for the CLI. */
export function nextStepHint(phase: Phase): string {
  switch (phase) {
    case "INIT":
      return 'Run "stepwise init".';
    case "SPEC":
      return 'Run "stepwise spec <what you want to build>".';
    case "SPEC_REVIEW":
      return 'Read .harness/spec.md (edit it if you like), then run "stepwise approve", or ask for changes with "stepwise spec --feedback <changes>".';
    case "ANSWER_KEY":
    case "PLAN":
      return 'Run "stepwise plan".';
    case "PLAN_REVIEW":
      return 'Look over the plan with "stepwise plan", then run "stepwise approve", or ask for changes with "stepwise plan --feedback <changes>".';
    case "GENERATE_CHUNK":
    case "PRESENT":
      return 'Run "stepwise next" to see the next chunk.';
    case "AWAIT_DECISION":
      return 'Review the chunk (it is in your files; "stepwise next" shows it again), then run "stepwise approve", "stepwise reject [--reason <why>]" for a different approach, or "stepwise back" to undo it.';
    case "RECONCILE":
      return 'LarkCode has reviewed your edits to the chunk and needs you: see "stepwise review", answer its questions and accept or reject its proposals, then run "stepwise approve" (or "stepwise back" to keep reviewing the chunk).';
    case "ALTERNATIVE":
      return 'You rejected the chunk. Run "stepwise next" to see a different approach (or "stepwise back" to return to the previous chunk).';
    case "REPLAN":
      return 'You changed direction, so the rest of the plan needs updating. Run "stepwise replan" (or "stepwise back" to reopen the chunk).';
    case "REPLAN_REVIEW":
      return 'Look over the plan changes with "stepwise replan", then run "stepwise approve" to take them or "stepwise reject" to keep the old plan, or ask for changes with "stepwise replan --feedback <changes>".';
    case "QUIZ":
      return 'The chunk is in your files. Take its quiz with "stepwise quiz" ("stepwise reexplain" explains the chunk again). Where quizzes are optional, "stepwise quiz skip" or "stepwise approve" skips it; you can also "stepwise reject" the chunk or go "stepwise back".';
    case "VERIFY":
      return 'The chunk is in your files. Get manual tests for it with "stepwise verify", try each one and check it off with "stepwise verify check <n>...", then run "stepwise approve". Where manual tests are optional, "stepwise verify skip" skips them; you can also "stepwise reject" the chunk or go "stepwise back".';
    case "CHECKPOINT":
    case "REWIND":
      return "This step isn't available in this version of LarkCode yet.";
    case "DONE":
      return 'Every chunk is approved. Run "stepwise back" to reopen the last one, or "stepwise init --force" to start another session.';
    default:
      return assertNever(phase);
  }
}
