import type { HarnessView } from "@stepwise/rpc";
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

/** The actions for the current phase (Approve, Reject, Back, ...), with Cancel while something runs. */
export function ActionBar({ harness, isRejecting, setRejecting, discardEdits, setDiscardEdits }: Props) {
  const { state, controls, runAction } = useSessionContext();
  const guide = guideFor(harness.phase);
  const isBusy = state.busy !== undefined;
  const hasPendingReview = harness.pendingReviewItems.length > 0;
  const hasOpenQuizRound = harness.quiz?.rounds.at(-1)?.graded === false;
  const discardId = useId();
  // Skipping is only offered where quizzes are optional.
  const actions = guide.actions.filter((action) => action.id !== "skipQuiz" || harness.quiz?.mode !== "gated");

  const isDisabled = (action: SessionAction): boolean =>
    isBusy ||
    (action.id === "approve" && harness.phase === "RECONCILE" && hasPendingReview) ||
    (action.id === "startQuiz" && hasOpenQuizRound);

  return (
    <div className="action-bar">
      <div className="guide">
        <strong>{guide.title}</strong>
        <span>{guide.hint}</span>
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
        <div className="actions">
          {actions.map((action, i) => (
            <button
              key={action.id}
              type="button"
              className={i === 0 ? "primary" : undefined}
              disabled={isDisabled(action)}
              onClick={() => {
                if (action.id === "reject" && action.asksReason) setRejecting(true);
                else void runAction(action.id);
              }}
            >
              {action.label}
            </button>
          ))}
          {harness.phase === "AWAIT_DECISION" || harness.phase === "QUIZ" ? (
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
          {isBusy ? (
            <button type="button" onClick={() => void controls.cancel()}>
              Cancel
            </button>
          ) : null}
        </div>
      )}
    </div>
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
    <form className="actions" onSubmit={submit}>
      <label htmlFor={id}>Why reject it? (optional)</label>
      <input
        id={id}
        value={reason}
        placeholder="For example: too complex, wrong library"
        onChange={(event) => setReason(event.target.value)}
      />
      <button type="submit" className="primary" disabled={disabled}>
        Reject chunk
      </button>
      <button type="button" onClick={onCancel}>
        Never mind
      </button>
    </form>
  );
}
