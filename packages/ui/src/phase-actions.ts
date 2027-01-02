import { t } from "@larkcode/i18n";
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

const back = (): SessionAction => ({ id: "back", label: t`Back` });
const reexplain = (): SessionAction => ({ id: "reexplain", label: t`Re-explain` });

/**
 * Whether the chunk on show waits for the user's decision, or is one they approved and went back to look at (it
 * moves on with Next chunk, without approving again).
 */
export type ChunkDecision = "undecided" | "approved";

/** The actions bar for `phase`: a short title, a hint and the buttons, primary first. */
export function guideFor(phase: Phase, decision: ChunkDecision = "undecided"): PhaseGuide {
  if (phase === "AWAIT_DECISION" && decision === "approved") return approvedChunkGuide();
  switch (phase) {
    case "INIT":
    case "SPEC":
      return {
        title: t`Describe what to build`,
        hint: t`Ask a question or describe a change in the chat. The planner may ask a few questions first.`,
        actions: [],
      };
    case "SPEC_REVIEW":
      return {
        title: t`Review the HLD`,
        hint: t`Read the High Level Design in the Plan tab. Approve it and LarkCode writes the LLD, or ask for changes in the chat.`,
        actions: [{ id: "approve", label: t`Approve HLD` }],
      };
    case "ANSWER_KEY":
    case "PLAN":
      return {
        title: t`Write the LLD`,
        hint: t`LarkCode writes the LLD: the design split into small chunks, in order, that each leave the project building. Each chunk's code is written when you reach it.`,
        actions: [{ id: "plan", label: t`Write the LLD` }],
      };
    case "PLAN_REVIEW":
      return {
        title: t`Review the LLD`,
        hint: t`Look over the Low Level Design and its chunks in the Plan tab. Approve the LLD, or ask for changes in the chat.`,
        actions: [{ id: "approve", label: t`Approve LLD` }],
      };
    case "GENERATE_CHUNK":
    case "PRESENT":
      return {
        title: t`Next chunk`,
        hint: t`LarkCode writes the next chunk into your files and explains it.`,
        actions: [{ id: "next", label: t`Show next chunk` }],
      };
    case "ALTERNATIVE":
      return {
        title: t`Another try`,
        hint: t`LarkCode can write the chunk you sent back again, with what you asked for, or you can go back.`,
        actions: [{ id: "next", label: t`Write it again` }, back()],
      };
    case "AWAIT_DECISION":
      return {
        title: t`Your decision`,
        hint: t`The chunk is in your files. Edit it in your editor if you like, then approve it, reject it for a different approach, or go back.`,
        actions: [
          { id: "approve", label: t`Approve` },
          { id: "reject", label: t`Reject…`, asksReason: true },
          reexplain(),
          back(),
        ],
      };
    case "QUIZ":
      return {
        title: t`Quiz`,
        hint: t`The chunk is in your files. Check you understand it with a short quiz in the Quiz panel, or ask for it to be explained again.`,
        actions: [
          { id: "startQuiz", label: t`Take the quiz` },
          { id: "skipQuiz", label: t`Skip the quiz` },
          reexplain(),
          { id: "reject", label: t`Reject…`, asksReason: true },
          back(),
        ],
      };
    case "VERIFY":
      return {
        title: t`Manual tests`,
        hint: t`The chunk is in your files. Try it by hand with the tests in the Manual tests panel, check off each one that works, then approve the chunk.`,
        actions: [
          { id: "startManualTests", label: t`Get manual tests` },
          { id: "approve", label: t`Approve` },
          { id: "skipManualTests", label: t`Skip manual tests` },
          reexplain(),
          { id: "reject", label: t`Reject…`, asksReason: true },
          back(),
        ],
      };
    case "RECONCILE":
      return {
        title: t`Review of your edits`,
        hint: t`LarkCode reviewed your edits and needs you: answer its questions here or in the Review panel, and decide on any fixes there. Then approve the chunk.`,
        actions: [{ id: "approve", label: t`Approve` }, back()],
      };
    case "REPLAN":
      return {
        title: t`Update the LLD`,
        hint: t`You changed direction, so the rest of the LLD needs updating. Only the chunks that depend on the change are rewritten.`,
        actions: [{ id: "replan", label: t`Update the LLD` }, back()],
      };
    case "REPLAN_REVIEW":
      return {
        title: t`Review the LLD changes`,
        hint: t`See the proposed changes in the Plan tab. Take them, keep the old LLD, or ask for changes in the chat.`,
        actions: [
          { id: "approve", label: t`Take the new LLD` },
          { id: "reject", label: t`Keep the old LLD`, asksReason: false },
          back(),
        ],
      };
    case "DONE":
      return {
        title: t`Done`,
        hint: t`Every chunk is approved. Ask for something new in the chat, or go back to reopen the last chunk.`,
        actions: [back()],
      };
    case "CHECKPOINT":
    case "REWIND":
      return { title: phase, hint: t`This step isn't available in this version of LarkCode yet.`, actions: [] };
    default:
      return assertNever(phase);
  }
}

/** The actions bar for a chunk the user approved and went back to look at. */
function approvedChunkGuide(): PhaseGuide {
  return {
    title: t`Approved`,
    hint: t`You approved this chunk already. Look it over, then go on with Next chunk: the chunks after it come back as you left them.`,
    actions: [
      { id: "approve", label: t`Next chunk` },
      { id: "reject", label: t`Reject…`, asksReason: true },
      reexplain(),
      back(),
    ],
  };
}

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
