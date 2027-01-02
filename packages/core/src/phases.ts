import { t } from "@larkcode/i18n";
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
  await assertNotReadOnly(store, t`move the session to ${to}`);
  const next: Cursor = {
    phase: to,
    chunkId: options.chunkId === undefined ? cursor.chunkId : options.chunkId,
    approvedSha: options.approvedSha === undefined ? cursor.approvedSha : options.approvedSha,
    attempt: 0,
  };
  await store.writeCursor(next);
  // The test data LarkCode prepared for the manual tests goes once the chunk leaves them, however it leaves.
  if (cursor.phase === "VERIFY" && to !== "VERIFY") await store.removeManualTestData();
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
  throw new PhaseError(cursor.phase, action);
}

/**
 * A step asked for at the wrong phase. Its message gives the next step as CLI commands; the desktop app shows
 * `uiMessage` instead, which says the same in terms of the app's panels and buttons.
 */
export class PhaseError extends LarkCodeError {
  override name = "PhaseError";
  constructor(
    readonly phase: Phase,
    /** Completes "Can't ... now", such as "go back". */
    readonly action: string,
  ) {
    super(t`Can't ${action} now: the session is at ${phase}. ${nextStepHint(phase)}`);
  }

  /** The message for the desktop app: where the session is, in words, and what to do there. */
  get uiMessage(): string {
    return t`Can't ${this.action} now: ${phaseSummary(this.phase)} ${uiNextStepHint(this.phase)}`;
  }
}

/** Where the session is in `phase`, as one sentence for any client (no commands or buttons). */
export function phaseSummary(phase: Phase): string {
  switch (phase) {
    case "INIT":
      return t`LarkCode isn't set up in this project yet.`;
    case "SPEC":
      return t`no task is under way, so there is no High Level Design (HLD) yet.`;
    case "SPEC_REVIEW":
      return t`the High Level Design (HLD) is written and waiting for your review.`;
    case "ANSWER_KEY":
    case "PLAN":
      return t`the HLD is approved, and the Low Level Design (LLD) hasn't been written yet.`;
    case "PLAN_REVIEW":
      return t`the LLD is written and waiting for your review; no chunk has been delivered yet.`;
    case "GENERATE_CHUNK":
    case "PRESENT":
      return t`the LLD is approved and the next chunk hasn't been written yet.`;
    case "ALTERNATIVE":
      return t`you sent the chunk back, and its new version hasn't been written yet.`;
    case "QUIZ":
      return t`a chunk is in your files, waiting for its quiz.`;
    case "VERIFY":
      return t`a chunk is in your files, waiting for its manual tests.`;
    case "AWAIT_DECISION":
      return t`a chunk is in your files, waiting for your decision.`;
    case "RECONCILE":
      return t`LarkCode reviewed your edits to the chunk and needs your answers.`;
    case "REPLAN":
      return t`you changed direction, and the update to the rest of the LLD hasn't been written yet.`;
    case "REPLAN_REVIEW":
      return t`an update to the rest of the LLD is waiting for your review.`;
    case "CHECKPOINT":
    case "REWIND":
      return t`the session is at ${phase}, which this version of LarkCode doesn't support yet.`;
    case "DONE":
      return t`every chunk is approved, so the task is finished.`;
    default:
      return assertNever(phase);
  }
}

/** What the user should do next in `phase`, as one sentence for the desktop app: its panels, buttons and chat. */
export function uiNextStepHint(phase: Phase): string {
  switch (phase) {
    case "INIT":
      return t`Set the project up from the start screen.`;
    case "SPEC":
      return t`Describe what to build in the chat.`;
    case "SPEC_REVIEW":
      return t`Read it in the Plan tab, then approve it and I'll write the LLD, or tell me in the chat what to change.`;
    case "ANSWER_KEY":
    case "PLAN":
      return t`Press Write the LLD, or ask me in the chat to write it. To change the HLD first, ask me to go back to the HLD.`;
    case "PLAN_REVIEW":
      return t`Look it over in the Plan tab, then approve it, or tell me in the chat what to change.`;
    case "GENERATE_CHUNK":
    case "PRESENT":
    case "ALTERNATIVE":
      return t`Press Next, or ask me in the chat for the next chunk.`;
    case "QUIZ":
      return t`Take or skip the quiz in the Quiz panel, or approve, reject or go back from the decision card.`;
    case "VERIFY":
      return t`Get the manual tests in the Manual tests panel and check each one off, or skip them where they are optional.`;
    case "AWAIT_DECISION":
      return t`Review it in the Changes tab, then approve it, reject it or go back.`;
    case "RECONCILE":
      return t`Answer each item in the Review panel, then approve the chunk.`;
    case "REPLAN":
      return t`Press Update the LLD, or go back to reopen the chunk.`;
    case "REPLAN_REVIEW":
      return t`Look over the changes in the Plan tab, then take them or keep the old LLD.`;
    case "CHECKPOINT":
    case "REWIND":
      return t`Start fresh from the decision card's menu.`;
    case "DONE":
      return t`Describe the next thing to build in the chat, or go back to reopen the last chunk.`;
    default:
      return assertNever(phase);
  }
}

/**
 * `text` for the desktop app: drops every sentence that tells the user to run a `larkcode` command or pass a
 * command-line flag (core's messages are written for the CLI), and fenced code blocks of such commands. The app
 * says what to do in its own words, and the user never needs a terminal for the session.
 */
export function withoutCliGuidance(text: string): string {
  // A code block of commands goes with the clause that introduces it ("To go back, run:").
  const withoutBlocks = text.replace(/(?:[^\n.!?]*:[ \t]*\n+)?```[^\n]*\n([\s\S]*?)```/g, (block, body: string) =>
    CLI_COMMAND.test(body) ? "" : block,
  );
  const paragraphs = withoutBlocks.split(/\n{2,}/).map((paragraph) =>
    paragraph
      .split("\n")
      .map((line) =>
        line
          .split(/(?<=[.!?]\s+)|(?<=[。！？])/)
          .map((sentence) => withoutCliCommand(sentence))
          .join("")
          .trimEnd(),
      )
      .filter((line) => line.trim() !== "")
      .join("\n")
      .trim(),
  );
  return paragraphs.filter((paragraph) => paragraph !== "").join("\n\n");
}

/** A `larkcode` subcommand, such as `larkcode lld` or "larkcode restart spec" (the app's name is "LarkCode"). */
const CLI_COMMAND = /\blarkcode\s+[a-z]/;

const JAPANESE_TEXT = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** The flags core's CLI messages mention, such as "Pass --feedback to change it". */
const CLI_FLAG = /(?:^|[\s("`])--(?:feedback|discard-edits|reason|force)\b/;

/**
 * `sentence` without its CLI guidance: what it says before the first command or flag ("Chunk 001 has a quiz to pass
 * before you can approve it: run ..." keeps the part before the colon), or nothing when little is left ("Run ...").
 */
function withoutCliCommand(sentence: string): string {
  const command = CLI_COMMAND.exec(sentence);
  const flag = CLI_FLAG.exec(sentence);
  const at = Math.min(command?.index ?? Number.POSITIVE_INFINITY, flag?.index ?? Number.POSITIVE_INFINITY);
  if (at === Number.POSITIVE_INFINITY) return sentence;
  // Japanese puts the verb last, so what comes before the command isn't a clause of its own.
  if (JAPANESE_TEXT.test(sentence)) return "";
  const before = sentence
    .slice(0, at)
    .replace(/["`'(]+$/, "")
    .replace(/(?:[\s:;,(—-]|\b(?:run|with|use|using|or|then|and|see|start|pass|try|type)\b)+$/i, "")
    .trim();
  return before.split(/\s+/).length >= 4 ? `${before}.${/\s*$/.exec(sentence)?.[0] ?? ""}` : "";
}

/** What the user should do next in `phase`, as one sentence for the CLI. */
export function nextStepHint(phase: Phase): string {
  switch (phase) {
    case "INIT":
      return t`Run "larkcode init".`;
    case "SPEC":
      return t`Run "larkcode hld <what you want to build>", or "larkcode change <what>" for a small change.`;
    case "SPEC_REVIEW":
      return t`Read the High Level Design (spec.md in the folder "larkcode status" shows; edit it if you like), then run "larkcode approve", or ask for changes with "larkcode hld --feedback <changes>".`;
    case "ANSWER_KEY":
    case "PLAN":
      return t`Run "larkcode lld".`;
    case "PLAN_REVIEW":
      return t`Look over the Low Level Design and its chunks with "larkcode lld", then run "larkcode approve", or ask for changes with "larkcode lld --feedback <changes>".`;
    case "GENERATE_CHUNK":
    case "PRESENT":
      return t`Run "larkcode next" to see the next chunk.`;
    case "AWAIT_DECISION":
      return t`Review the chunk (it is in your files; "larkcode next" shows it again), then run "larkcode approve", "larkcode fix --problem <text>" to have something in it fixed, "larkcode reject [--reason <why>]" for a different approach, or "larkcode back" to undo it.`;
    case "RECONCILE":
      return t`LarkCode has reviewed your edits to the chunk and needs you: see "larkcode review", answer its questions and accept or reject its proposals, then run "larkcode approve" (or "larkcode back" to keep reviewing the chunk).`;
    case "ALTERNATIVE":
      return t`You sent the chunk back. Run "larkcode next" to see its new version (or "larkcode back" to return to the previous chunk).`;
    case "REPLAN":
      return t`You changed direction, so the rest of the plan needs updating. Run "larkcode replan" (or "larkcode back" to reopen the chunk).`;
    case "REPLAN_REVIEW":
      return t`Look over the plan changes with "larkcode replan", then run "larkcode approve" to take them or "larkcode reject" to keep the old plan, or ask for changes with "larkcode replan --feedback <changes>".`;
    case "QUIZ":
      return t`The chunk is in your files. Take its quiz with "larkcode quiz" ("larkcode reexplain" explains the chunk again). Where quizzes are optional, "larkcode quiz skip" or "larkcode approve" skips it; you can also "larkcode reject" the chunk or go "larkcode back".`;
    case "VERIFY":
      return t`The chunk is in your files. Get manual tests for it with "larkcode verify", try each one and check it off with "larkcode verify check <n>...", then run "larkcode approve". Where manual tests are optional, "larkcode verify skip" skips them; you can also "larkcode reject" the chunk or go "larkcode back".`;
    case "CHECKPOINT":
    case "REWIND":
      return t`This step isn't available in this version of LarkCode yet.`;
    case "DONE":
      return t`Every chunk is approved. Run "larkcode change <what>" for a small change, "larkcode back" to reopen the last one, or "larkcode init --force" to start another session.`;
    default:
      return assertNever(phase);
  }
}
