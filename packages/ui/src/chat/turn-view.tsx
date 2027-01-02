import { type Message, msg, t, textOf } from "@larkcode/i18n";
import {
  type ChatOffer,
  type ChatRoute,
  type ChatStep,
  type ChatTrigger,
  type ChatTurn,
  OFFER_CHOICE_LABELS,
  type OfferChoice,
} from "@larkcode/schema";
import { memo, type ReactNode, useEffect, useState } from "react";
import { Alert, Book, Check, ChevronRight, ListPlan, Pencil, Question, Spinner, Wrench } from "../icons.js";
import { rich } from "../rich.js";
import { useLanguage } from "../use-language.js";
import type { LiveStep, LiveTurn, PendingQuestion } from "../use-session.js";
import { type PendingAttachment, PendingAttachments, SavedAttachments } from "./attachments.js";
import { CodeSelectionView } from "./code-selection-view.js";
import { InlineMarkdown, Markdown } from "./markdown.js";

const ROUTE_LABELS: Readonly<Record<ChatRoute, Message>> = {
  answer: msg("Answered"),
  quick: msg("Quick change"),
  plan: msg("Full plan"),
  offer: msg("Your choice"),
  feedback: msg("Feedback"),
  explain: msg("Explained"),
  session: msg("Moved the session"),
  context: msg("Conversation"),
};

/**
 * What started a turn: the user's message as a bubble, with the files it carried, or the button they pressed as a
 * small line. `pending` are the files of a message still being handled, before they are saved with the turn.
 */
export function TriggerView({ trigger, pending }: { trigger: ChatTrigger; pending?: readonly PendingAttachment[] }) {
  if (trigger.type === "action") {
    return (
      <div className="chat-action">
        <ChevronRight size={12} />
        <span>{trigger.label}</span>
      </div>
    );
  }
  return (
    <div className="chat-user">
      <div className="chat-user-bubble">
        {trigger.mode === "plan" ? (
          <span className="chat-mode-tag">
            <ListPlan size={11} /> {t`Plan`}
          </span>
        ) : null}
        {trigger.mode === "explain" ? (
          <span className="chat-mode-tag">
            <Book size={11} /> {t`Explain`}
          </span>
        ) : null}
        {trigger.attachments ? <SavedAttachments attachments={trigger.attachments} /> : null}
        {pending ? <PendingAttachments attachments={pending} /> : null}
        {trigger.code ? <CodeSelectionView code={trigger.code} /> : null}
        <p>{trigger.text}</p>
      </div>
    </div>
  );
}

/**
 * A section that starts collapsed (unless `startsOpen`), like a tool call in Claude Code: a one-line summary that opens to show the
 * details. Open state is the user's alone; new content doesn't open it.
 */
function Collapsible({
  summary,
  icon,
  children,
  className,
  startsOpen = false,
}: {
  summary: ReactNode;
  icon: ReactNode;
  children: ReactNode;
  className?: string;
  /** Opens it at first, for what is happening right now. */
  startsOpen?: boolean;
}) {
  const [isOpen, setOpen] = useState(startsOpen);
  return (
    <div className={`chat-collapsible${className ? ` ${className}` : ""}${isOpen ? " is-open" : ""}`}>
      <button type="button" className="chat-collapsible-toggle" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <span className="chat-collapsible-icon">{icon}</span>
        <span className="chat-collapsible-summary">{summary}</span>
        <ChevronRight size={12} className="chat-chevron" />
      </button>
      {isOpen ? <div className="chat-collapsible-body">{children}</div> : null}
    </div>
  );
}

function ReasoningView({ text, isLive }: { text: string; isLive?: boolean }) {
  return (
    <Collapsible
      className="chat-reasoning"
      icon={isLive ? <Spinner size={12} /> : <ThoughtIcon />}
      summary={isLive ? t`Thinking…` : t`Thought process`}
    >
      <div className="markdown chat-reasoning-text">
        <Markdown text={text} />
      </div>
    </Collapsible>
  );
}

function ThoughtIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 16 16" aria-hidden="true" focusable="false" className="icon">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2.4" />
    </svg>
  );
}

function StepIcon({ kind }: { kind: ChatStep["kind"] }) {
  if (kind === "question") return <Question size={12} />;
  if (kind === "answer") return <ChevronRight size={12} />;
  return <Check size={12} />;
}

function StepsView({ steps }: { steps: readonly ChatStep[] }) {
  const count = steps.length;
  return (
    <Collapsible
      className="chat-steps"
      icon={<Wrench size={12} />}
      summary={count === 1 ? t`1 step` : t`${count} steps`}
    >
      <ol className="chat-step-list">
        {steps.map((step, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed once written and may repeat an entry, so its position is part of its identity.
          <li key={`${i}-${step.text}`} className={`chat-step chat-step-${step.kind}`}>
            <span className="chat-step-icon">
              <StepIcon kind={step.kind} />
            </span>
            <span>
              <InlineMarkdown text={step.text} />
            </span>
          </li>
        ))}
      </ol>
    </Collapsible>
  );
}

/** A run of a turn's steps: notes stand alone, and the steps between them are grouped. */
export type StepRun<T> =
  | { type: "note"; item: T; index: number }
  | { type: "steps"; items: { item: T; index: number }[] };

/**
 * Splits `items` into runs for the chat: each note on its own, shown as text, and the steps between two notes as one
 * group, shown collapsed. Each item keeps its index in `items`.
 */
export function stepRuns<T>(items: readonly T[], isNote: (item: T) => boolean): StepRun<T>[] {
  const runs: StepRun<T>[] = [];
  items.forEach((item, index) => {
    const last = runs.at(-1);
    if (isNote(item)) runs.push({ type: "note", item, index });
    else if (last?.type === "steps") last.items.push({ item, index });
    else runs.push({ type: "steps", items: [{ item, index }] });
  });
  return runs;
}

/** A note: what LarkCode found or decided, as a line of text among the steps. */
function NoteView({ text }: { text: string }) {
  return (
    <div className="chat-reply-text chat-note">
      <Markdown text={text} />
    </div>
  );
}

/** A recorded turn's steps: notes as text, and the steps between them collapsed. */
function SavedStepsView({ steps }: { steps: readonly ChatStep[] }) {
  return (
    <>
      {stepRuns(steps, (step) => step.kind === "note").map((run) =>
        run.type === "note" ? (
          <NoteView key={`note-${run.index}`} text={run.item.text} />
        ) : (
          <StepsView key={`steps-${run.items[0]?.index}`} steps={run.items.map(({ item }) => item)} />
        ),
      )}
    </>
  );
}

/**
 * A recorded turn: the trigger, then LarkCode's reasoning and steps (collapsed), its reply and any offer. Memoised, as a
 * long chat has hundreds: typing in the chat box or a live step must not draw them all again. So `onTakeOffer` has to be
 * the same function each time, and `canTakeOffer` change only for a turn whose offer is open.
 */
export const TurnView = memo(function TurnView({
  turn,
  canTakeOffer,
  onTakeOffer,
}: {
  turn: ChatTurn;
  canTakeOffer: boolean;
  onTakeOffer: (turnId: string, choice: OfferChoice) => void;
}) {
  useLanguage(); // Memoised, so a change of language has to reach it by itself.
  const failed = turn.outcome !== "done";
  return (
    <article className="chat-turn" aria-label={turnLabel(turn.trigger)}>
      <TriggerView trigger={turn.trigger} />
      <div className={`chat-assistant${failed ? " is-failed" : ""}`}>
        {turn.route ? <div className="chat-route">{textOf(ROUTE_LABELS[turn.route])}</div> : null}
        {turn.reasoning ? <ReasoningView text={turn.reasoning} /> : null}
        {turn.steps.length > 0 ? <SavedStepsView steps={turn.steps} /> : null}
        <div className="chat-reply">
          {turn.reply.map((paragraph, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed once written and may repeat an entry, so its position is part of its identity.
            <div key={`${i}-${paragraph}`} className={failed && i === turn.reply.length - 1 ? "chat-error" : undefined}>
              {failed && i === turn.reply.length - 1 ? <Alert size={13} /> : null}
              <div className="chat-reply-text">
                <Markdown text={paragraph} />
              </div>
            </div>
          ))}
        </div>
        {turn.offer?.status === "open" ? (
          <div className="chat-offer">
            {offerChoices(turn.offer).map((choice, i) => (
              <button
                key={choice}
                type="button"
                className={i === 0 ? "primary" : undefined}
                disabled={!canTakeOffer}
                onClick={() => onTakeOffer(turn.id, choice)}
              >
                {textOf(OFFER_CHOICE_LABELS[choice])}
              </button>
            ))}
          </div>
        ) : null}
        {turn.offer && turn.offer.status !== "open" ? (
          <p className="chat-offer-settled">{textOf(OFFER_SETTLED[turn.offer.status])}</p>
        ) : null}
      </div>
    </article>
  );
});

/** The choices an open offer has, the likeliest first: one chunk only when the request may be small. */
function offerChoices(offer: ChatOffer): OfferChoice[] {
  return offer.size === "unsure" ? ["one-chunk", "split", "plan"] : ["plan", "split"];
}

const OFFER_SETTLED = {
  plan: msg("You chose a full plan."),
  split: msg("You chose chunks split by feature."),
  "one-chunk": msg("You chose one chunk."),
  quick: msg("You chose a quick change."),
  folded: msg("Folded into the next request, which covers both."),
  dismissed: msg("Offer closed."),
} as const;

/** What the live turn can do with the planner's question. */
export interface QuestionControls {
  /** Sends an answer: a suggestion's text, or "" to let the planner decide. */
  onAnswer: (answer: string) => void;
  /** Moves to the chat box to type an answer of the user's own. */
  onOther: () => void;
}

/**
 * Whether a live step is still running: a keyed sub-step until it reports that it is done (a check command, a model
 * call), and otherwise only the latest step. A note is never running.
 */
export function isRunningStep(steps: readonly LiveStep[], index: number): boolean {
  const step = steps[index];
  if (step === undefined || step.done || step.isNote) return false;
  return step.key !== undefined || steps.slice(index + 1).every((later) => later.isNote);
}

/** A group of the live turn's steps, open, each running one with a spinner and how long it has been going. */
function LiveStepsView({
  steps,
  group,
  now,
  isPaused,
}: {
  steps: readonly LiveStep[];
  group: readonly { item: LiveStep; index: number }[];
  now: number;
  isPaused: boolean;
}) {
  const isGroupRunning = !isPaused && group.some(({ index }) => isRunningStep(steps, index));
  return (
    <Collapsible
      className="chat-steps"
      icon={isGroupRunning ? <Spinner size={12} /> : <Wrench size={12} />}
      summary={group.length === 1 ? t`1 step` : t`${group.length} steps`}
      startsOpen
    >
      <ol className="chat-step-list">
        {group.map(({ item: step, index }) => {
          const isRunning = !isPaused && isRunningStep(steps, index);
          return (
            <li
              key={step.key ?? `${step.startedAt}:${step.text}`}
              className={`chat-step chat-step-step${isRunning ? " is-running" : ""}`}
            >
              <span className="chat-step-icon">{isRunning ? <Spinner size={11} /> : <Check size={12} />}</span>
              <span>
                <InlineMarkdown text={step.text} />
              </span>
              {isRunning ? (
                <span className="chat-elapsed chat-step-elapsed">
                  {formatElapsed(Math.max(0, Math.floor((now - step.startedAt) / 1000)))}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </Collapsible>
  );
}

/**
 * The turn in progress: what started it, the reasoning, notes and steps so far (each running step with its own timer), and
 * the planner's question, if any. The chat box's Stop button cancels it.
 */
export function LiveTurnView({
  live,
  question,
  ...controls
}: { live: LiveTurn; question: PendingQuestion | undefined } & QuestionControls) {
  const now = useNow();
  const elapsed = Math.max(0, Math.floor((now - live.startedAt) / 1000));
  const { steps } = live;
  return (
    <article className="chat-turn is-live" aria-label={turnLabel(live.trigger)} aria-busy="true">
      <TriggerView trigger={live.trigger} pending={live.attachments} />
      <div className="chat-assistant">
        {live.reasoning ? <ReasoningView text={live.reasoning} isLive={!question} /> : null}
        {stepRuns(steps, (step) => step.isNote === true).map((run) =>
          run.type === "note" ? (
            <NoteView key={run.item.key ?? `${run.item.startedAt}:${run.item.text}`} text={run.item.text} />
          ) : (
            <LiveStepsView
              key={run.items[0]?.item.key ?? `${run.items[0]?.item.startedAt}`}
              steps={steps}
              group={run.items}
              now={now}
              isPaused={question !== undefined}
            />
          ),
        )}
        {question ? (
          <QuestionCard question={question} {...controls} />
        ) : (
          <div className="chat-working" role="status">
            <Spinner size={12} />
            <span className="chat-working-text">
              {steps.length === 0 && !live.reasoning ? t`Thinking` : t`Working`}
            </span>
            <span className="chat-elapsed">{formatElapsed(elapsed)}</span>
          </div>
        )}
      </div>
    </article>
  );
}

/**
 * The planner's question: its suggested answers as numbered choices, then "Other" to type an answer of the user's
 * own, and a way to let the planner decide.
 */
export function QuestionCard({ question, onAnswer, onOther }: { question: PendingQuestion } & QuestionControls) {
  const { suggestions } = question;
  const range = suggestions.length === 1 ? "1" : `1–${suggestions.length}`;
  return (
    <section className="chat-question" aria-label={t`The planner has a question`}>
      <div className="chat-question-label">
        <Question size={12} /> {t`The planner has a question`}
      </div>
      <div className="markdown chat-question-text">
        <Markdown text={question.question} />
      </div>
      {suggestions.length > 0 ? (
        <>
          <ol className="question-options">
            {suggestions.map((suggestion, i) => (
              <li key={suggestion}>
                <button type="button" className="question-option" onClick={() => onAnswer(suggestion)}>
                  <span className="question-option-key" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span>
                    <InlineMarkdown text={suggestion} />
                  </span>
                </button>
              </li>
            ))}
            <li>
              <button type="button" className="question-option is-other" onClick={onOther}>
                <span className="question-option-key" aria-hidden="true">
                  <Pencil size={11} />
                </span>
                <span>{t`Other (type your own)`}</span>
              </button>
            </li>
          </ol>
          <div className="question-footer">
            <span className="chat-hint question-hint">{rich`Pick one, or type ${range} or your own answer below.`}</span>
            <button type="button" className="ghost" onClick={() => onAnswer("")}>{t`Let the planner decide`}</button>
          </div>
        </>
      ) : (
        <p className="chat-hint">{t`Answer below, or leave it blank and the planner decides.`}</p>
      )}
    </section>
  );
}

function turnLabel(trigger: ChatTrigger): string {
  return trigger.type === "message" ? t`Your message` : trigger.label;
}

/** The time now, updated every second. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** "4s", "1m 05s". */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}
