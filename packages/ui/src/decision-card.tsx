import type { HarnessView, ResumeView } from "@larkcode/rpc";
import type { ChatAttachment, ChatMode, CodeSelection, Phase } from "@larkcode/schema";
import { type FormEvent, useId, useState } from "react";
import { pendingFromSaved, SavedAttachments } from "./chat/attachments.js";
import { CodeSelectionView } from "./chat/code-selection-view.js";
import { Close } from "./icons.js";
import { approvedAhead, chunkDecision, guideFor, type SessionAction } from "./phase-actions.js";
import { useSessionContext } from "./session-context.js";
import { StartOverMenu } from "./start-over.js";
import { useDoneDismissed } from "./use-done-dismissed.js";

type Props = {
  /** The project's folder, for remembering that its Done card was closed. */
  projectRoot: string;
  harness: HarnessView;
  isRejecting: boolean;
  setRejecting: (isRejecting: boolean) => void;
  discardEdits: boolean;
  setDiscardEdits: (discardEdits: boolean) => void;
};

/**
 * What LarkCode is waiting for, above the chat box: the phase's title and hint with its actions (Approve, Reject,
 * Back, ...). Hidden when the session only waits for a message, or once the user closes the Done card.
 */
export function DecisionCard(props: Props) {
  const { harness } = props;
  const resume = harness.chatMode === "explain" ? null : harness.resume;
  // A message cut short before it changed anything is resumed by sending it again; anything else by the phase's
  // own next step, which reuses the saved work.
  if (resume?.trigger.type === "message" && MESSAGE_PHASES.includes(harness.phase)) {
    return (
      <>
        <ResumeMessageCard
          resume={resume}
          text={resume.trigger.text}
          mode={resume.trigger.mode}
          attachments={resume.trigger.attachments ?? []}
          code={resume.trigger.code}
        />
        <PhaseCard {...props} resume={null} />
      </>
    );
  }
  return <PhaseCard {...props} resume={resume} />;
}

/** Phases where nothing is under way, so a message is how work starts. */
const MESSAGE_PHASES: readonly Phase[] = ["INIT", "SPEC", "DONE"];

/** One line on what an interrupted step left, for the card that resumes it. */
function savedNote(resume: ResumeView): string {
  const count = resume.savedSteps;
  return `It stopped before finishing, with ${count} finished step${count === 1 ? "" : "s"} saved. Resuming reuses them instead of starting over.`;
}

function PhaseCard({
  projectRoot,
  harness,
  resume,
  isRejecting,
  setRejecting,
  discardEdits,
  setDiscardEdits,
}: Props & { resume: ResumeView | null }) {
  const { state, runAction, controls, isConfirmingChange, setConfirmingChange } = useSessionContext();
  const { isDismissed, dismiss } = useDoneDismissed(projectRoot, harness.phase);
  const decision = chunkDecision(harness);
  const guide = guideFor(harness.phase, decision);
  // Approved chunks kept after this one, which changing (or rejecting) it would undo.
  const keptApproved = harness.phase === "AWAIT_DECISION" && decision === "approved" ? approvedAhead(harness) : 0;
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
  if (actions.length === 0 || isDismissed) return null;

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
  const current = harness.presented ? harness.plan.chunks[index] : undefined;
  const position = current ? `${index + 1} of ${harness.plan.chunks.length}` : undefined;
  const offersDiscard = harness.phase === "AWAIT_DECISION" || harness.phase === "QUIZ" || harness.phase === "VERIFY";
  // The phase's main step picks up the interrupted one. Going back is never that step.
  const isResuming = resume !== null && actions[0]?.id !== "back";

  return (
    <section className="decision-card" aria-label="Next step">
      <div className="decision-text">
        <div className="decision-title">
          {/* The position and the label stay on one line; the chunk's title takes the rest and wraps. */}
          <span className="decision-heading">
            {position ? <span className="decision-position">{position}</span> : null}
            <strong>{guide.title}</strong>
          </span>
          {current ? (
            <span className="decision-chunk" title={current.title}>
              {current.title}
            </span>
          ) : null}
          {harness.phase === "DONE" ? (
            <button type="button" className="ghost decision-close" aria-label="Close" title="Close" onClick={dismiss}>
              <Close size={12} />
            </button>
          ) : null}
        </div>
        <p>{guide.hint}</p>
        {keptApproved > 0 ? <p className="decision-warning">{invalidatesWarning(keptApproved)}</p> : null}
        {isResuming && resume ? <p className="decision-resume">{savedNote(resume)}</p> : null}
        {isReadOnly ? (
          <p className="decision-read-only">Explain mode is read-only. Switch to Code or Plan to act on this.</p>
        ) : null}
      </div>
      {isConfirmingChange && keptApproved > 0 ? (
        <ConfirmChange
          count={keptApproved}
          disabled={isBusy}
          onCancel={() => setConfirmingChange(false)}
          onConfirm={() => void runAction("approve", { confirmed: true })}
        />
      ) : isRejecting ? (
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
              {isResuming && i === 0 ? `Resume: ${action.label}` : action.label}
            </button>
          ))}
          {isResuming ? (
            <button
              type="button"
              className="ghost"
              disabled={isBusy}
              onClick={() => void controls.run("Discarding the saved work", "session.discardResume", {})}
            >
              Start over
            </button>
          ) : null}
          <StartOverMenu harness={harness} disabled={isBusy || isReadOnly} />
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

/** Says what changing an approved chunk does to the `count` approved chunks kept after it. */
function invalidatesWarning(count: number): string {
  const chunks = count === 1 ? "the approved chunk after it" : `the ${count} approved chunks after it`;
  return (
    `Changing this chunk, or rejecting it, undoes the approval of ${chunks}: LarkCode writes ` +
    `${count === 1 ? "it" : "them"} again on top of your change, and you approve ${count === 1 ? "it" : "them"} again.`
  );
}

/** Asks before moving on from an approved chunk the user changed, which undoes the approvals kept after it. */
function ConfirmChange({
  count,
  disabled,
  onCancel,
  onConfirm,
}: {
  count: number;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="decision-confirm" role="alert">
      <p>
        You changed this chunk since you approved it. {invalidatesWarning(count)} Undo your change instead to keep them.
      </p>
      <div className="decision-actions">
        <button type="button" className="primary" disabled={disabled} onClick={onConfirm}>
          Keep my change and redo later chunks
        </button>
        <button type="button" onClick={onCancel}>
          Never mind
        </button>
      </div>
    </div>
  );
}

/** Offers to send a message again that was cut short, with the work it had finished. */
function ResumeMessageCard({
  resume,
  text,
  mode,
  attachments,
  code,
}: {
  resume: ResumeView;
  text: string;
  mode: ChatMode;
  attachments: readonly ChatAttachment[];
  code: CodeSelection | undefined;
}) {
  const { state, controls } = useSessionContext();
  const isBusy = state.busy !== undefined;
  return (
    <section className="decision-card" aria-label="Interrupted message">
      <div className="decision-text">
        <div className="decision-title">
          <strong>Pick up where you left off</strong>
        </div>
        <p className="decision-quote">{text}</p>
        {attachments.length > 0 ? <SavedAttachments attachments={attachments} /> : null}
        {code ? <CodeSelectionView code={code} /> : null}
        <p className="decision-resume">{savedNote(resume)}</p>
      </div>
      <div className="decision-actions">
        <button
          type="button"
          className="primary"
          disabled={isBusy}
          onClick={() => void controls.chat(text, mode, { attachments: attachments.map(pendingFromSaved), code })}
        >
          Resume
        </button>
        <button
          type="button"
          className="ghost"
          disabled={isBusy}
          onClick={() => void controls.run("Discarding the saved work", "session.discardResume", {})}
        >
          Discard
        </button>
      </div>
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
