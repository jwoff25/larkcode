import {
  type DeliveryEvent,
  isFixing,
  type ManualTestsEvent,
  type PlanningEvent,
  type QuizEvent,
  type ReconcileEvent,
  type ReplanEvent,
} from "@larkcode/core";
import { assertNever, type ChunkSource } from "@larkcode/schema";

/** Every progress event a session action can report. */
export type ProgressEvent = PlanningEvent | DeliveryEvent | ReconcileEvent | ReplanEvent | QuizEvent | ManualTestsEvent;

/** One line for the user about a step of a long action, or undefined when the step isn't worth showing. */
export function describeProgress(event: ProgressEvent): string | undefined {
  switch (event.type) {
    case "answer-key-writing":
      return event.round === 1
        ? "Writing the answer key (hidden)..."
        : `Fixing the answer key (attempt ${event.round})...`;
    case "answer-key-failed":
      return firstLine(event.problem);
    case "answer-key-passed": {
      const { files, checks } = event.answerKey;
      return `Answer key ready: ${plural(files.length, "file")}, build ${checks.build}, tests ${checks.test}.`;
    }
    case "plan-writing":
      return event.round === 1 ? "Planning the chunks..." : `Re-planning the chunks (attempt ${event.round})...`;
    case "plan-outlining":
      return "Planning the chunks...";
    case "plan-checking":
    case "replan-checking":
      return `Building after "${event.title}"...`;
    case "plan-failed":
    case "replan-failed":
    case "chunk-rewrite-failed":
      return event.issues.map(firstLine).join("; ") || undefined;
    case "answer-key-unchecked":
    case "plan-unchecked":
      return event.message;
    // The line budget is the chunker's guidance only; the user doesn't need to hear about it.
    case "plan-oversize":
    case "replan-oversize":
    case "chunk-oversize":
      return undefined;
    case "chunk-preparing":
      if (event.source === "alternative" && isFixing(event.chunk)) return `Fixing "${event.chunk.title}"...`;
      return PREPARING[event.source](`"${event.chunk.title}"`);
    case "chunk-rewriting":
      return event.round > 1 ? `Fixing the chunk (attempt ${event.round})...` : undefined;
    case "chunk-unused-support":
    case "chunk-unwired":
    case "chunk-preexisting-failure":
    case "chunk-unchecked":
    case "fix-not-the-code":
      return event.message;
    case "chunk-building":
      return "Building...";
    case "chunk-explaining":
      return "Explaining it...";
    case "chunk-skipped":
      return `Skipping "${event.chunk.title}": your code already does it.`;
    case "edits-classifying":
      return `You edited the chunk. Reviewing your edits (${plural(event.hunkCount, "change")})...`;
    case "fix-checking":
      return `Building the proposed fix for item ${event.item}...`;
    case "completion-writing":
      return `Writing a completion for item ${event.item}...`;
    case "replan-writing":
      return event.round === 1 ? "Updating the rest of the LLD..." : `Re-planning (attempt ${event.round})...`;
    case "quiz-writing":
      return event.round === 1 ? "Writing the quiz..." : "Writing new questions...";
    case "manual-tests-writing":
      return "Writing manual tests...";
    default:
      return assertNever(event);
  }
}

const WARNING_EVENTS = new Set<ProgressEvent["type"]>([
  "plan-unchecked",
  "answer-key-unchecked",
  "chunk-preexisting-failure",
  "chunk-unchecked",
  "fix-not-the-code",
]);

/**
 * A warning: LarkCode kept going past a failed check rather than stop the step. A check the project already failed
 * (such as an `npm install` that can't resolve its packages) means the chunk wasn't fully checked, and only the user
 * can fix it, so it belongs in the reply rather than buried in the steps. So does why a fix changed nothing.
 */
export type WarningEvent = Extract<
  ProgressEvent,
  {
    type:
      | "plan-unchecked"
      | "answer-key-unchecked"
      | "chunk-preexisting-failure"
      | "chunk-unchecked"
      | "fix-not-the-code";
  }
>;

/** Whether `event` is a warning worth repeating in the step's reply, not just showing as a step. */
export function isWarningEvent(event: ProgressEvent): event is WarningEvent {
  return WARNING_EVENTS.has(event.type);
}

const PREPARING: Readonly<Record<ChunkSource, (what: string) => string>> = {
  "answer-key": (what) => `Preparing ${what}...`,
  generated: (what) => `Writing ${what}...`,
  regenerated: (what) =>
    `Preparing ${what}. The project has changed since the plan was made, so it is being rewritten to fit...`,
  alternative: (what) => `Writing a different approach to ${what}...`,
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}
