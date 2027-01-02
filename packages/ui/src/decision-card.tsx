import { t } from "@larkcode/i18n";
import type { HarnessView, ResumeView } from "@larkcode/rpc";
import type { ChatAttachment, ChatMode, CodeSelection, Phase } from "@larkcode/schema";
import { type FormEvent, useId, useState } from "react";
import { pendingFromSaved, SavedAttachments } from "./chat/attachments.js";
import { CodeSelectionView } from "./chat/code-selection-view.js";
import { Close } from "./icons.js";
import {
  approvedAhead,
  chunkDecision,
  guideFor,
  isActionBlocked,
  offeredActions,
  type SessionAction,
} from "./phase-actions.js";
import { rich } from "./rich.js";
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
 * Back, ...). One line while a turn runs, when nothing on it can be used. Hidden when the session only waits for a
 * message, or once the user closes the Done card.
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
  return count === 1
    ? t`It stopped before finishing, with 1 finished step saved. Resuming reuses it instead of starting over.`
    : t`It stopped before finishing, with ${count} finished steps saved. Resuming reuses them instead of starting over.`;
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
  const discardId = useId();
  const actions = offeredActions(harness);
  if (actions.length === 0 || isDismissed) return null;

  const isReadOnly = harness.chatMode === "explain";
  const isDisabled = (action: SessionAction): boolean => isBusy || isReadOnly || isActionBlocked(harness, action.id);

  const index = harness.plan.chunks.findIndex((chunk) => chunk.id === harness.chunkId);
  const current = harness.presented ? harness.plan.chunks[index] : undefined;
  const position = current ? t`${index + 1} of ${harness.plan.chunks.length}` : undefined;
  const offersDiscard = harness.phase === "AWAIT_DECISION" || harness.phase === "QUIZ" || harness.phase === "VERIFY";
  // The phase's main step picks up the interrupted one. Going back is never that step.
  const isResuming = resume !== null && actions[0]?.id !== "back";

  /** Throws the saved work away and runs the step from its beginning, as the button says. */
  const startOver = async () => {
    const isDiscarded = await controls.run(t`Discarding the saved work`, "session.discardResume", {});
    if (isDiscarded && actions[0]) await runAction(actions[0].id);
  };

  // A form the user has open stays, with what they typed.
  const isCompact = state.live !== undefined && !isRejecting && !isConfirmingChange;

  return (
    <section className={`decision-card${isCompact ? " is-compact" : ""}`} aria-label={t`Next step`}>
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
            <button
              type="button"
              className="ghost decision-close"
              aria-label={t`Close`}
              title={t`Close`}
              onClick={dismiss}
            >
              <Close size={12} />
            </button>
          ) : null}
        </div>
        {isCompact ? null : (
          <>
            <p>{guide.hint}</p>
            {keptApproved > 0 ? <p className="decision-warning">{invalidatesWarning(keptApproved)}</p> : null}
            {isResuming && resume ? <p className="decision-resume">{savedNote(resume)}</p> : null}
            {isReadOnly ? (
              <p className="decision-read-only">{t`Explain mode is read-only. Switch to Code or Plan to act on this.`}</p>
            ) : null}
          </>
        )}
      </div>
      {isCompact ? null : isConfirmingChange && keptApproved > 0 ? (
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
              {isResuming && i === 0 ? t`Resume: ${action.label}` : action.label}
            </button>
          ))}
          {isResuming ? (
            <button
              type="button"
              className="ghost"
              disabled={isBusy}
              onClick={() => void startOver()}
            >{t`Start over`}</button>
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
              <label htmlFor={discardId}>{t`Discard my edits on Reject or Back`}</label>
            </span>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** Says what changing an approved chunk does to the `count` approved chunks kept after it. */
function invalidatesWarning(count: number): string {
  return count === 1
    ? t`Changing this chunk, or rejecting it, undoes the approval of the approved chunk after it: LarkCode writes it again on top of your change, and you approve it again.`
    : t`Changing this chunk, or rejecting it, undoes the approval of the ${count} approved chunks after it: LarkCode writes them again on top of your change, and you approve them again.`;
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
      <p>{rich`You changed this chunk since you approved it. ${invalidatesWarning(count)} Undo your change instead to keep them.`}</p>
      <div className="decision-actions">
        <button
          type="button"
          className="primary"
          disabled={disabled}
          onClick={onConfirm}
        >{t`Keep my change and redo later chunks`}</button>
        <button type="button" onClick={onCancel}>{t`Never mind`}</button>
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
    <section className="decision-card" aria-label={t`Interrupted message`}>
      <div className="decision-text">
        <div className="decision-title">
          <strong>{t`Pick up where you left off`}</strong>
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
        >{t`Resume`}</button>
        <button
          type="button"
          className="ghost"
          disabled={isBusy}
          onClick={() => void controls.run(t`Discarding the saved work`, "session.discardResume", {})}
        >{t`Discard`}</button>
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
      <label htmlFor={id}>{t`Why reject it? (optional)`}</label>
      <input
        id={id}
        value={reason}
        placeholder={t`For example: too complex, wrong library`}
        onChange={(event) => setReason(event.target.value)}
      />
      <div className="decision-actions">
        <button type="submit" className="primary" disabled={disabled}>{t`Reject chunk`}</button>
        <button type="button" onClick={onCancel}>{t`Never mind`}</button>
      </div>
    </form>
  );
}
