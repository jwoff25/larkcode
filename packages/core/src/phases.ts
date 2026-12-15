import { assertNever, type ChunkId, type Config, type Cursor, manualTestMode, type Phase } from "@larkcode/schema";
import type { CheckCache } from "./checks.js";
import { LarkCodeError } from "./errors.js";
import { assertNotReadOnly } from "./read-only.js";
import type { HarnessStore } from "./store.js";

/** Options shared by the session commands. */
export interface SessionOptions {
  /** Clock override for tests. */
  now?: () => Date;
  signal?: AbortSignal;
  /** Remembers finished check runs, so a step run again after an interruption skips them (see `ResumeJournal`). */
  checkCache?: CheckCache;
}

/**
 * Moves the session to `to`: writes `cursor.json` and appends a transition to `log.jsonl`. Returns the new cursor.
 * `attempt` resets, since it counts tries within one phase.
 * @throws ReadOnlyModeError in explain mode, which never moves the session.
 */
export async function moveTo(
  store: HarnessStore,
  cursor: Cursor,
  to: Phase,
  options: { now: () => Date; chunkId?: ChunkId | null; approvedSha?: string | null },
): Promise<Cursor> {
  await assertNotReadOnly(store, `move the session to ${to}`);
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
 * Throws a `LarkCodeError` naming the current phase and the next step unless the session is in one of `allowed`.
 * `action` completes "Can't ... now", such as "write a spec".
 */
export function requirePhase(cursor: Cursor, allowed: readonly Phase[], action: string): void {
  if (allowed.includes(cursor.phase)) return;
  throw new LarkCodeError(`Can't ${action} now: the session is at ${cursor.phase}. ${nextStepHint(cursor.phase)}`);
}

/** What the user should do next in `phase`, as one sentence for the CLI. */
export function nextStepHint(phase: Phase): string {
  switch (phase) {
    case "INIT":
      return 'Run "larkcode init".';
    case "SPEC":
      return 'Run "larkcode hld <what you want to build>".';
    case "SPEC_REVIEW":
      return 'Read the High Level Design in .harness/spec.md (edit it if you like), then run "larkcode approve", or ask for changes with "larkcode hld --feedback <changes>".';
    case "ANSWER_KEY":
    case "PLAN":
      return 'Run "larkcode lld".';
    case "PLAN_REVIEW":
      return 'Look over the Low Level Design and its chunks with "larkcode lld", then run "larkcode approve", or ask for changes with "larkcode lld --feedback <changes>".';
    case "GENERATE_CHUNK":
    case "PRESENT":
      return 'Run "larkcode next" to see the next chunk.';
    case "AWAIT_DECISION":
      return 'Review the chunk (it is in your files; "larkcode next" shows it again), then run "larkcode approve", "larkcode reject [--reason <why>]" for a different approach, or "larkcode back" to undo it.';
    case "RECONCILE":
      return 'LarkCode has reviewed your edits to the chunk and needs you: see "larkcode review", answer its questions and accept or reject its proposals, then run "larkcode approve" (or "larkcode back" to keep reviewing the chunk).';
    case "ALTERNATIVE":
      return 'You rejected the chunk. Run "larkcode next" to see a different approach (or "larkcode back" to return to the previous chunk).';
    case "REPLAN":
      return 'You changed direction, so the rest of the plan needs updating. Run "larkcode replan" (or "larkcode back" to reopen the chunk).';
    case "REPLAN_REVIEW":
      return 'Look over the plan changes with "larkcode replan", then run "larkcode approve" to take them or "larkcode reject" to keep the old plan, or ask for changes with "larkcode replan --feedback <changes>".';
    case "QUIZ":
      return 'The chunk is in your files. Take its quiz with "larkcode quiz" ("larkcode reexplain" explains the chunk again). Where quizzes are optional, "larkcode quiz skip" or "larkcode approve" skips it; you can also "larkcode reject" the chunk or go "larkcode back".';
    case "VERIFY":
      return 'The chunk is in your files. Get manual tests for it with "larkcode verify", try each one and check it off with "larkcode verify check <n>...", then run "larkcode approve". Where manual tests are optional, "larkcode verify skip" skips them; you can also "larkcode reject" the chunk or go "larkcode back".';
    case "CHECKPOINT":
    case "REWIND":
      return "This step isn't available in this version of LarkCode yet.";
    case "DONE":
      return 'Every chunk is approved. Run "larkcode back" to reopen the last one, or "larkcode init --force" to start another session.';
    default:
      return assertNever(phase);
  }
}
