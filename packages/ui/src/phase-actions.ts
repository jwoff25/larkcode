import type { HarnessView } from "@larkcode/rpc";
import { assertNever, type Phase } from "@larkcode/schema";

/** A button in the actions bar. `reject` asks for an optional reason first. */
export type SessionAction =
  | { id: "approve"; label: string }
  | { id: "reject"; label: string; asksReason: boolean }
  | { id: "back"; label: string }
  | { id: "next"; label: string }
  | { id: "plan"; label: string }
  | { id: "replan"; label: string }
  | { id: "startQuiz"; label: string }
  | { id: "skipQuiz"; label: string }
  | { id: "startManualTests"; label: string }
  | { id: "skipManualTests"; label: string }
  | { id: "reexplain"; label: string };

export type SessionActionId = SessionAction["id"];

/** What the user can do in a phase, and one sentence on what LarkCode is waiting for. */
export interface PhaseGuide {
  title: string;
  hint: string;
  actions: SessionAction[];
}

const BACK: SessionAction = { id: "back", label: "Back" };
const REEXPLAIN: SessionAction = { id: "reexplain", label: "Re-explain" };

/**
 * Whether the chunk on show waits for the user's decision, or is one they approved and went back to look at (it
 * moves on with Next chunk, without approving again).
 */
export type ChunkDecision = "undecided" | "approved";

/** The actions bar for `phase`: a short title, a hint and the buttons, primary first. */
export function guideFor(phase: Phase, decision: ChunkDecision = "undecided"): PhaseGuide {
  if (phase === "AWAIT_DECISION" && decision === "approved") return APPROVED_CHUNK;
  switch (phase) {
    case "INIT":
    case "SPEC":
      return {
        title: "Describe what to build",
        hint: "Ask a question or describe a change in the chat. The planner may ask a few questions first.",
        actions: [],
      };
    case "SPEC_REVIEW":
      return {
        title: "Review the HLD",
        hint: "Read the High Level Design in the Plan tab. Approve it and LarkCode writes the LLD, or ask for changes in the chat.",
        actions: [{ id: "approve", label: "Approve HLD" }],
      };
    case "ANSWER_KEY":
    case "PLAN":
      return {
        title: "Write the LLD",
        hint: "LarkCode writes the LLD: the design split into small chunks, in order, that each leave the project building. Each chunk's code is written when you reach it.",
        actions: [{ id: "plan", label: "Write the LLD" }],
      };
    case "PLAN_REVIEW":
      return {
        title: "Review the LLD",
        hint: "Look over the Low Level Design and its chunks in the Plan tab. Approve the LLD, or ask for changes in the chat.",
        actions: [{ id: "approve", label: "Approve LLD" }],
      };
    case "GENERATE_CHUNK":
    case "PRESENT":
      return {
        title: "Next chunk",
        hint: "LarkCode writes the next chunk into your files and explains it.",
        actions: [{ id: "next", label: "Show next chunk" }],
      };
    case "ALTERNATIVE":
      return {
        title: "Another try",
        hint: "LarkCode can write the chunk you sent back again, with what you asked for, or you can go back.",
        actions: [{ id: "next", label: "Write it again" }, BACK],
      };
    case "AWAIT_DECISION":
      return {
        title: "Your decision",
        hint: "The chunk is in your files. Edit it in your editor if you like, then approve it, reject it for a different approach, or go back.",
        actions: [
          { id: "approve", label: "Approve" },
          { id: "reject", label: "Reject…", asksReason: true },
          REEXPLAIN,
          BACK,
        ],
      };
    case "QUIZ":
      return {
        title: "Quiz",
        hint: "The chunk is in your files. Check you understand it with a short quiz in the Quiz panel, or ask for it to be explained again.",
        actions: [
          { id: "startQuiz", label: "Take the quiz" },
          { id: "skipQuiz", label: "Skip the quiz" },
          REEXPLAIN,
          { id: "reject", label: "Reject…", asksReason: true },
          BACK,
        ],
      };
    case "VERIFY":
      return {
        title: "Manual tests",
        hint: "The chunk is in your files. Try it by hand with the tests in the Manual tests panel, check off each one that works, then approve the chunk.",
        actions: [
          { id: "startManualTests", label: "Get manual tests" },
          { id: "approve", label: "Approve" },
          { id: "skipManualTests", label: "Skip manual tests" },
          REEXPLAIN,
          { id: "reject", label: "Reject…", asksReason: true },
          BACK,
        ],
      };
    case "RECONCILE":
      return {
        title: "Review of your edits",
        hint: "LarkCode reviewed your edits and needs you: answer its questions here or in the Review panel, and decide on any fixes there. Then approve the chunk.",
        actions: [{ id: "approve", label: "Approve" }, BACK],
      };
    case "REPLAN":
      return {
        title: "Update the LLD",
        hint: "You changed direction, so the rest of the LLD needs updating. Only the chunks that depend on the change are rewritten.",
        actions: [{ id: "replan", label: "Update the LLD" }, BACK],
      };
    case "REPLAN_REVIEW":
      return {
        title: "Review the LLD changes",
        hint: "See the proposed changes in the Plan tab. Take them, keep the old LLD, or ask for changes in the chat.",
        actions: [
          { id: "approve", label: "Take the new LLD" },
          { id: "reject", label: "Keep the old LLD", asksReason: false },
          BACK,
        ],
      };
    case "DONE":
      return {
        title: "Done",
        hint: "Every chunk is approved. Ask for something new in the chat, or go back to reopen the last chunk.",
        actions: [BACK],
      };
    case "CHECKPOINT":
    case "REWIND":
      return { title: phase, hint: "This step isn't available in this version of LarkCode yet.", actions: [] };
    default:
      return assertNever(phase);
  }
}

/** The actions bar for a chunk the user approved and went back to look at. */
const APPROVED_CHUNK: PhaseGuide = {
  title: "Approved",
  hint: "You approved this chunk already. Look it over, then go on with Next chunk: the chunks after it come back as you left them.",
  actions: [
    { id: "approve", label: "Next chunk" },
    { id: "reject", label: "Reject…", asksReason: true },
    REEXPLAIN,
    BACK,
  ],
};

/**
 * The actions the decision card offers for `harness`: its phase's, less those that don't apply. Skipping is only
 * offered where quizzes (or manual tests) are optional, and once manual tests are written, checking them off and
 * approving is what's left.
 */
export function offeredActions(
  harness: Pick<HarnessView, "phase" | "plan" | "chunkId" | "quiz" | "manualTests">,
): SessionAction[] {
  return guideFor(harness.phase, chunkDecision(harness)).actions.filter((action) => {
    if (action.id === "skipQuiz") return harness.quiz?.mode !== "gated";
    if (action.id === "skipManualTests") return harness.manualTests?.mode !== "gated";
    if (action.id === "startManualTests") return harness.manualTests?.isWritten !== true;
    return true;
  });
}

/** True while an offered action waits for something else first: open review items, unchecked gated tests, an open quiz. */
export function isActionBlocked(
  { phase, pendingReviewItems, manualTests, quiz }: HarnessView,
  id: SessionActionId,
): boolean {
  if (id === "startQuiz") return quiz?.rounds.at(-1)?.graded === false;
  if (id !== "approve") return false;
  if (phase === "RECONCILE") return pendingReviewItems.length > 0;
  return (
    phase === "VERIFY" &&
    manualTests?.mode === "gated" &&
    (manualTests.isWritten !== true || manualTests.tests.some((test) => !test.checked))
  );
}

/** True when `phase` offers the action `id`, such as for a menu command. */
export function canRun(phase: Phase, id: SessionActionId, decision: ChunkDecision = "undecided"): boolean {
  return guideFor(phase, decision).actions.some((action) => action.id === id);
}

/** Whether the chunk on show is undecided or already approved, from the plan. */
export function chunkDecision(harness: Pick<HarnessView, "plan" | "chunkId">): ChunkDecision {
  const chunk = harness.plan.chunks.find((c) => c.id === harness.chunkId);
  return chunk?.status === "approved" ? "approved" : "undecided";
}

/** How many approved chunks after the one on show are kept, and stop standing if the user changes it. */
export function approvedAhead(harness: Pick<HarnessView, "keptChunks">): number {
  return harness.keptChunks.filter((kept) => kept.isApproved).length;
}
