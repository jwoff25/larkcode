import type { HarnessView } from "@larkcode/rpc";
import { type FormEvent, useId, useState } from "react";
import { guideFor, type SessionAction } from "./phase-actions.js";
import { useSessionContext } from "./session-context.js";

type Props = {
  harness: HarnessView;
  isRejecting: boolean;
  setRejecting: (isRejecting: boolean) => void;
  discardEdits: boolean;
  setDiscardEdits: (discardEdits: boolean) => void;
};

/**
 * What LarkCode is waiting for, above the chat box: the phase's title and hint with its actions (Approve, Reject,
 * Back, ...). Hidden when the session only waits for a message.
 */
export function DecisionCard({ harness, isRejecting, setRejecting, discardEdits, setDiscardEdits }: Props) {
  const { state, runAction } = useSessionContext();
  const guide = guideFor(harness.phase);
  const isBusy = state.busy !== undefined;
  const hasPendingReview = harness.pendingReviewItems.length > 0;
  const hasOpenQuizRound = harness.quiz?.rounds.at(-1)?.graded === false;
  const discardId = useId();
  const manualTests = harness.manualTests;
  const hasOpenManualTests = manualTests?.tests.some((test) => !test.checked) === true;
  const actions = guide.actions.filter((action) => {
    // Skipping is only offered where quizzes (or manual tests) are optional.
    if (action.id === "skipQuiz") return harness.quiz?.mode !== "gated";
    if (action.id === "skipManualTests") return manualTests?.mode !== "gated";
    // Once the tests are written, checking them off and approving is what's left.
    if (action.id === "startManualTests") return manualTests?.isWritten !== true;
    return true;
  });
  if (actions.length === 0) return null;

  const isReadOnly = harness.chatMode === "explain";
  const isDisabled = (action: SessionAction): boolean =>
    isBusy ||
    isReadOnly ||
    (action.id === "approve" && harness.phase === "RECONCILE" && hasPendingReview) ||
    (action.id === "approve" &&
      harness.phase === "VERIFY" &&
      manualTests?.mode === "gated" &&
      (manualTests.isWritten !== true || hasOpenManualTests)) ||
    (action.id === "startQuiz" && hasOpenQuizRound);

  const index = harness.plan.chunks.findIndex((chunk) => chunk.id === harness.chunkId);
  const position = index >= 0 && harness.presented ? `Chunk ${index + 1} of ${harness.plan.chunks.length}` : undefined;
  const offersDiscard = harness.phase === "AWAIT_DECISION" || harness.phase === "QUIZ" || harness.phase === "VERIFY";

  return (
    <section className="decision-card" aria-label="Next step">
      <div className="decision-text">
        <div className="decision-title">
          {position ? <span className="decision-position">{position}</span> : null}
          <strong>{guide.title}</strong>
        </div>
        <p>{guide.hint}</p>
        {isReadOnly ? (
          <p className="decision-read-only">Explain mode is read-only. Switch to Code or Plan to act on this.</p>
        ) : null}
      </div>
      {isRejecting ? (
        <RejectForm
          disabled={isBusy}
          onCancel={() => setRejecting(false)}
          onReject={(reason) => {
            setRejecting(false);
            void runAction("reject", { reason });
          }}
        />
      ) : (
        <div className="decision-actions">
          {actions.map((action, i) => (
            <button
              key={action.id}
              type="button"
              // Going back is never the main thing to do, even when it is the only thing (DONE).
              className={i === 0 && action.id !== "back" ? "primary" : undefined}
              disabled={isDisabled(action)}
              onClick={() => {
                if (action.id === "reject" && action.asksReason) setRejecting(true);
                else void runAction(action.id);
              }}
            >
              {action.label}
            </button>
          ))}
          {offersDiscard ? (
            <span className="discard">
              <input
                id={discardId}
                type="checkbox"
                checked={discardEdits}
                onChange={(event) => setDiscardEdits(event.target.checked)}
              />
              <label htmlFor={discardId}>Discard my edits on Reject or Back</label>
            </span>
          ) : null}
        </div>
      )}
    </section>
  );
}

function RejectForm({
  disabled,
  onCancel,
  onReject,
}: {
  disabled: boolean;
  onCancel: () => void;
  onReject: (reason: string | undefined) => void;
}) {
  const [reason, setReason] = useState("");
  const id = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onReject(reason.trim() === "" ? undefined : reason.trim());
  };
  return (
    <form className="decision-reject" onSubmit={submit}>
      <label htmlFor={id}>Why reject it? (optional)</label>
      <input
        id={id}
        value={reason}
        placeholder="For example: too complex, wrong library"
        onChange={(event) => setReason(event.target.value)}
      />
      <div className="decision-actions">
        <button type="submit" className="primary" disabled={disabled}>
          Reject chunk
        </button>
        <button type="button" onClick={onCancel}>
          Never mind
        </button>
      </div>
    </form>
  );
}
