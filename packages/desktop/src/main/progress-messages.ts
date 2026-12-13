import type {
  DeliveryEvent,
  ManualTestsEvent,
  PlanningEvent,
  QuizEvent,
  ReconcileEvent,
  ReplanEvent,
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
    case "plan-checking":
    case "replan-checking":
      return `Building after chunk ${event.chunkId}...`;
    case "plan-failed":
    case "replan-failed":
    case "chunk-rewrite-failed":
      return event.issues.map(firstLine).join("; ") || undefined;
    case "answer-key-unchecked":
    case "plan-unchecked":
    case "plan-oversize":
    case "replan-oversize":
    case "chunk-oversize":
      return event.message;
    case "chunk-preparing":
      return PREPARING[event.source](`chunk ${event.chunk.id} of ${event.total}: ${event.chunk.title}`);
    case "chunk-rewriting":
      return event.round > 1 ? `Rewriting the chunk (attempt ${event.round})...` : undefined;
    case "chunk-building":
      return "Building...";
    case "chunk-explaining":
      return "Explaining it...";
    case "chunk-skipped":
      return `Skipping chunk ${event.chunk.id} (${event.chunk.title}): your code already does it.`;
    case "edits-classifying":
      return `You edited the chunk. Reviewing your edits (${plural(event.hunkCount, "change")})...`;
    case "fix-checking":
      return `Building the proposed fix for item ${event.item}...`;
    case "completion-writing":
      return `Writing a completion for item ${event.item}...`;
    case "replan-writing":
      return event.round === 1 ? "Updating the rest of the plan..." : `Re-planning (attempt ${event.round})...`;
    case "quiz-writing":
      return event.round === 1 ? "Writing the quiz..." : "Writing new questions...";
    case "manual-tests-writing":
      return "Writing manual tests...";
    case "quiz-grading":
      return "Grading your answers...";
    default:
      return assertNever(event);
  }
}

const WARNING_EVENTS = new Set<ProgressEvent["type"]>([
  "plan-oversize",
  "replan-oversize",
  "chunk-oversize",
  "plan-unchecked",
  "answer-key-unchecked",
]);

/** A warning: LarkCode kept going past a check (line budget, build) rather than stop the step. */
export type WarningEvent = Extract<
  ProgressEvent,
  { type: "plan-oversize" | "replan-oversize" | "chunk-oversize" | "plan-unchecked" | "answer-key-unchecked" }
>;

/** Whether `event` is a warning worth repeating in the step's reply, not just showing as a step. */
export function isWarningEvent(event: ProgressEvent): event is WarningEvent {
  return WARNING_EVENTS.has(event.type);
}

const PREPARING: Readonly<Record<ChunkSource, (what: string) => string>> = {
  "answer-key": (what) => `Preparing ${what}...`,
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
