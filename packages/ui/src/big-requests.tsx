import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { BigRequestView } from "@larkcode/rpc";
import type { BigRequestPlace } from "@larkcode/schema";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { InlineMarkdown, Markdown } from "./chat/markdown.js";
import { Question } from "./icons.js";
import { rich } from "./rich.js";
import { useHarness, useSessionContext } from "./session-context.js";
import { useWorkspaceNav } from "./workspace-nav.js";

const PLACES: readonly { place: BigRequestPlace; label: Message; hint: Message }[] = [
  {
    place: "this-plan",
    label: msg("Add to the current plan"),
    hint: msg(
      "I draft what changes, you review only that, and new chunks join the plan. Approved chunks stay approved.",
    ),
  },
  {
    place: "next-plan",
    label: msg("Queue as the next plan"),
    hint: msg("It is saved under Up next, and gets its own design once this plan is done."),
  },
];

/** Where the window remembers that the user isn't ready to start the next plan `id` of the project at `projectRoot`. */
export function notYetStorageKey(projectRoot: string, id: string): string {
  return `larkcode.nextPlanNotYet:${projectRoot}:${id}`;
}

function isNotYet(key: string): boolean {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    // Storage can be unavailable; the card is then shown.
    return false;
  }
}

/** Phases with no task under way, where the next plan can start. */
const IDLE_PHASES: readonly string[] = ["SPEC", "DONE"];

/**
 * What the big requests that wait need from the user, above the chat box: where one goes, a look at what one changes
 * in the plan, and whether to start the next plan. They stay usable while a step runs, and hold nothing up.
 */
export function BigRequestCards({ projectRoot }: { projectRoot: string }) {
  const { harness, isBusy } = useHarness();
  const next = harness.bigRequests.find(({ state }) => state === "next-plan");
  return (
    <>
      {harness.bigRequests.map((request) => {
        if (request.state === "undecided") return <PlaceCard key={request.id} request={request} />;
        if (request.state === "review" || request.state === "failed")
          return <AdditionCard key={request.id} request={request} />;
        return null;
      })}
      {next && !isBusy && IDLE_PHASES.includes(harness.phase) ? (
        <StartNextCard key={next.id} projectRoot={projectRoot} request={next} isDone={harness.phase === "DONE"} />
      ) : null}
    </>
  );
}

function Card({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <section className="chat-question" aria-label={`${label}: ${title}`}>
      <div className="chat-question-label">
        <Question size={12} /> {label}
      </div>
      {children}
    </section>
  );
}

function PlaceCard({ request }: { request: BigRequestView }) {
  const { controls } = useSessionContext();
  const { harness } = useHarness();
  // The suggested one comes first.
  const places = PLACES.toSorted(
    (a, b) => Number(b.place === request.suggested) - Number(a.place === request.suggested),
  );
  return (
    <Card label={t`Add this to the current plan, or make it the next one?`} title={request.title}>
      <p>
        {rich`${(
          <strong>
            <InlineMarkdown text={request.title} />
          </strong>
        )} is saved, so you don't have to ask again.`}
      </p>
      <ol className="question-options">
        {places.map(({ place, label, hint }, i) => (
          <li key={place}>
            <button
              type="button"
              className="question-option"
              disabled={harness.chatMode === "explain"}
              onClick={() => void controls.changeRequest(request.id, { type: "place", place })}
            >
              <span className="question-option-key" aria-hidden="true">
                {i + 1}
              </span>
              <span>
                {textOf(label)}
                {place === request.suggested ? ` ${t`(suggested)`}` : ""}
                <span className="big-request-hint">{textOf(hint)}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function AdditionCard({ request }: { request: BigRequestView }) {
  const { controls } = useSessionContext();
  const { harness } = useHarness();
  const { show } = useWorkspaceNav();
  const isReadOnly = harness.chatMode === "explain";
  const hasFailed = request.state === "failed";
  return (
    <Card
      label={hasFailed ? t`Couldn't draft what changes` : t`Review what is added to the plan`}
      title={request.title}
    >
      <p>
        <strong>
          <InlineMarkdown text={request.title} />
        </strong>
        {hasFailed ? `: ${request.problem ?? t`drafting failed.`}` : ` ${additionSize(request)}`}
      </p>
      <div className="decision-actions big-request-actions">
        {hasFailed ? (
          <button
            type="button"
            className="primary"
            disabled={isReadOnly}
            onClick={() => void controls.changeRequest(request.id, { type: "place", place: "this-plan" })}
          >{t`Try again`}</button>
        ) : (
          <button type="button" className="primary" onClick={() => show("plan")}>{t`Review it in the Plan tab`}</button>
        )}
      </div>
    </Card>
  );
}

function StartNextCard({
  projectRoot,
  request,
  isDone,
}: {
  projectRoot: string;
  request: BigRequestView;
  isDone: boolean;
}) {
  const key = notYetStorageKey(projectRoot, request.id);
  const [isDismissed, setDismissed] = useState(() => isNotYet(key));
  if (isDismissed) return null;
  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(key, "true");
    } catch (err) {
      // The choice still holds until the window closes; not remembering it isn't worth interrupting the user.
      console.warn("LarkCode: couldn't remember that the next plan waits", err);
    }
  };
  return (
    <Card label={t`Start the next plan?`} title={request.title}>
      <p>
        {rich`${(
          <strong>
            <InlineMarkdown text={request.title} />
          </strong>
        )} is up next.`}{" "}
        {isDone
          ? t`Starting it replaces the finished plan. Until then you can go back to its chunks or ask for more.`
          : ""}
      </p>
      <div className="decision-actions big-request-actions">
        <StartButton request={request} className="primary" />
        <button type="button" onClick={dismiss}>{t`Not yet`}</button>
      </div>
    </Card>
  );
}

function StartButton({ request, className }: { request: BigRequestView; className?: string }) {
  const { controls } = useSessionContext();
  const { harness, isBusy } = useHarness();
  return (
    <button
      type="button"
      className={className}
      disabled={isBusy || harness.chatMode === "explain"}
      onClick={() => void controls.run(t`Start next plan`, "session.startNextPlan", { id: request.id })}
    >{t`Start next plan`}</button>
  );
}

/** "adds 3 chunks (about 120 lines) at the end." */
function additionSize({ addition }: BigRequestView): string {
  if (!addition) return "";
  const count = addition.chunks.length;
  const lines = addition.chunks.reduce((sum, chunk) => sum + chunk.estLines, 0);
  const where = addition.before === null ? t`at the end` : t`before “${addition.before}”`;
  return count === 1
    ? t`adds 1 chunk (about ${lines} lines) ${where}.`
    : t`adds ${count} chunks (about ${lines} lines) ${where}.`;
}

/** The big requests that wait, in the Plan tab: what they change in this plan, to review, and the plans up next. */
export function BigRequestList() {
  const { harness } = useHarness();
  const joining = harness.bigRequests.filter(({ state }) => state !== "next-plan");
  const upNext = harness.bigRequests.filter(({ state }) => state === "next-plan");
  return (
    <>
      {joining.map((request) =>
        request.addition && request.state === "review" ? (
          <AdditionReview key={request.id} request={request} addition={request.addition} />
        ) : (
          <p key={request.id} className="muted big-request-note">
            {textOf(JOINING_NOTES[request.state])} <InlineMarkdown text={request.title} />
          </p>
        ),
      )}
      {upNext.length > 0 ? (
        <section className="big-requests" aria-label={t`Up next`}>
          <h3>{t`Up next`}</h3>
          <ol>
            {upNext.map((request) => (
              <UpNext key={request.id} request={request} />
            ))}
          </ol>
        </section>
      ) : null}
    </>
  );
}

const JOINING_NOTES: Readonly<Record<BigRequestView["state"], Message>> = {
  undecided: msg("Say in the chat whether this joins the plan or comes next:"),
  drafting: msg("Drafting what this changes in the plan:"),
  failed: msg("Couldn't draft what this changes in the plan (see the chat):"),
  review: msg(""),
  approved: msg("Joining the plan after the step that is running:"),
  "next-plan": msg(""),
};

function AdditionReview({
  request,
  addition,
}: {
  request: BigRequestView;
  addition: NonNullable<BigRequestView["addition"]>;
}) {
  const { controls } = useSessionContext();
  const { harness } = useHarness();
  const [isRevising, setRevising] = useState(false);
  const isReadOnly = harness.chatMode === "explain";
  return (
    <section className="big-requests addition" aria-label={t`Added to the plan: ${request.title}`}>
      <h3>
        {t`To review:`} <InlineMarkdown text={request.title} />
      </h3>
      <p className="muted">{rich`This ${additionSize(request)} Everything else in the plan stays as it is, and approved chunks stay approved.`}</p>
      <h4>{t`What changes in the HLD`}</h4>
      <div className="markdown">
        <Markdown text={addition.hld} />
      </div>
      <details>
        <summary>{t`What changes in the LLD`}</summary>
        <div className="markdown">
          <Markdown text={addition.lld} />
        </div>
      </details>
      <h4>{t`New chunks`}</h4>
      <ol className="chunk-list">
        {addition.chunks.map((chunk) => (
          <li key={`${chunk.title}:${chunk.intent}`}>
            <strong>
              <InlineMarkdown text={chunk.title} />
            </strong>
            <div className="muted">{rich`${chunk.estLines} lines · ${chunk.files.join(", ")}`}</div>
            <div>
              <InlineMarkdown text={chunk.intent} />
            </div>
          </li>
        ))}
      </ol>
      {isRevising ? (
        <ReviseForm
          onCancel={() => setRevising(false)}
          onRevise={(feedback) => void controls.changeRequest(request.id, { type: "revise", feedback })}
        />
      ) : (
        <div className="decision-actions">
          <button
            type="button"
            className="primary"
            disabled={isReadOnly}
            onClick={() => void controls.changeRequest(request.id, { type: "approve" })}
          >{t`Add to the plan`}</button>
          <button type="button" disabled={isReadOnly} onClick={() => setRevising(true)}>{t`Ask for changes`}</button>
          <button
            type="button"
            disabled={isReadOnly}
            onClick={() => void controls.changeRequest(request.id, { type: "place", place: "next-plan" })}
          >{t`Queue as the next plan instead`}</button>
          <RemoveButton request={request} />
        </div>
      )}
    </section>
  );
}

function ReviseForm({ onCancel, onRevise }: { onCancel: () => void; onRevise: (feedback: string) => void }) {
  const [feedback, setFeedback] = useState("");
  const id = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onRevise(feedback.trim());
  };
  return (
    <form className="big-request-form" onSubmit={submit}>
      <label htmlFor={id}>{t`What should be different?`}</label>
      <textarea id={id} rows={3} value={feedback} onChange={(event) => setFeedback(event.target.value)} />
      <div className="decision-actions">
        <button type="submit" className="primary" disabled={feedback.trim() === ""}>{t`Draft it again`}</button>
        <button type="button" onClick={onCancel}>{t`Never mind`}</button>
      </div>
    </form>
  );
}

function RemoveButton({ request }: { request: BigRequestView }) {
  const { controls } = useSessionContext();
  const { harness } = useHarness();
  const [isSure, setSure] = useState(false);
  return (
    <button
      type="button"
      className="ghost"
      disabled={harness.chatMode === "explain"}
      onBlur={() => setSure(false)}
      onClick={() => (isSure ? void controls.changeRequest(request.id, { type: "remove" }) : setSure(true))}
    >
      {isSure ? t`Remove for good?` : t`Remove`}
    </button>
  );
}

function UpNext({ request }: { request: BigRequestView }) {
  const { harness } = useHarness();
  const [isEditing, setEditing] = useState(false);
  if (isEditing) return <EditForm request={request} onClose={() => setEditing(false)} />;
  return (
    <li>
      <strong>
        <InlineMarkdown text={request.title} />
      </strong>
      <p className="big-request-text">{request.request}</p>
      {request.attachments.length > 0 ? (
        <p className="muted">
          {request.attachments.length === 1
            ? t`With the file ${request.attachments.join(", ")}`
            : t`With the files ${request.attachments.join(", ")}`}
        </p>
      ) : null}
      <div className="decision-actions">
        {IDLE_PHASES.includes(harness.phase) ? <StartButton request={request} /> : null}
        <button
          type="button"
          disabled={harness.chatMode === "explain"}
          onClick={() => setEditing(true)}
        >{t`Edit`}</button>
        <RemoveButton request={request} />
      </div>
    </li>
  );
}

function EditForm({ request, onClose }: { request: BigRequestView; onClose: () => void }) {
  const { controls } = useSessionContext();
  const [title, setTitle] = useState(request.title);
  const [text, setText] = useState(request.request);
  const id = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // A failed save keeps what the user typed.
    if (await controls.changeRequest(request.id, { type: "edit", title: title.trim(), request: text.trim() }))
      onClose();
  };
  return (
    <li>
      <form className="big-request-form" onSubmit={(event) => void submit(event)}>
        <label htmlFor={`${id}-title`}>{t`Title`}</label>
        <input id={`${id}-title`} value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
        <label htmlFor={`${id}-text`}>{t`What to build`}</label>
        <textarea id={`${id}-text`} rows={6} value={text} onChange={(event) => setText(event.target.value)} />
        <div className="decision-actions">
          <button
            type="submit"
            className="primary"
            disabled={title.trim() === "" || text.trim() === ""}
          >{t`Save`}</button>
          <button type="button" onClick={onClose}>{t`Cancel`}</button>
        </div>
      </form>
    </li>
  );
}
