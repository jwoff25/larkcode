import type { HarnessView } from "@larkcode/rpc";
import type { ChatMode, Phase } from "@larkcode/schema";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { BirdLogo } from "../bird-logo.js";
import { DecisionCard } from "../decision-card.js";
import { Alert, ArrowUp, Lock, Stop } from "../icons.js";
import { useSessionContext } from "../session-context.js";
import { ModeMenu, nextMode } from "./mode-menu.js";
import { QueuedMessages } from "./queued-messages.js";
import { LiveTurnView, TurnView } from "./turn-view.js";

/** What the chat box does with the text in `phase`, and what it says while empty. */
export function composerPlaceholder(phase: Phase, mode: ChatMode, hasQuestion: boolean, isBusy = false): string {
  if (hasQuestion) return "Answer the planner's question…";
  if (isBusy) return "Queue a message for when LarkCode is free…";
  if (mode === "explain") return "Ask about the HLD, the LLD or the code…";
  switch (phase) {
    case "SPEC_REVIEW":
      return "Ask for changes to the HLD…";
    case "PLAN_REVIEW":
      return "Ask for changes to the LLD…";
    case "REPLAN_REVIEW":
      return "Ask for changes to the updated LLD…";
    case "SPEC":
    case "DONE":
      return mode === "plan"
        ? "Describe what to build. LarkCode drafts a High Level Design first…"
        : "Ask a question or describe a change…";
    default:
      return "Ask about this chunk or the LLD…";
  }
}

const EXAMPLES = [
  "Explain how this project is organised",
  "Add a --verbose flag to the CLI",
  "Build a small REST API with tests",
];

type Props = {
  projectName: string;
  harness: HarnessView;
  isRejecting: boolean;
  setRejecting: (isRejecting: boolean) => void;
  discardEdits: boolean;
  setDiscardEdits: (discardEdits: boolean) => void;
};

/**
 * The chat: the conversation with LarkCode (each turn's reasoning and steps collapsed, the reply shown), what it is
 * waiting for, and the chat box with the Code / Plan / Explain mode menu.
 */
export function ChatPanel({ projectName, harness, ...decision }: Props) {
  const { state, controls } = useSessionContext();
  // The mode is the project's (`chat.json`), not the window's: core enforces explain mode's read-only rule.
  const mode = harness.chatMode;
  const [text, setText] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const isNearBottom = useRef(true);
  const inputId = useId();
  const isBusy = state.busy !== undefined;
  const question = state.question;
  // An answer may be blank (the planner then decides); a message may not. A message sent while busy is queued.
  const canSend = question !== undefined || text.trim() !== "";
  const willQueue = isBusy && question === undefined;
  const turns = harness.chat;
  const lastTurn = turns.at(-1);
  // A failure the chat already shows as the last turn's reply needn't be repeated in the banner.
  const showError =
    state.error !== undefined && !(lastTurn?.outcome === "failed" && lastTurn.reply.at(-1) === state.error);

  const setMode = (next: ChatMode) => {
    if (next !== mode && !isBusy) void controls.run("Switching mode", "session.setChatMode", { mode: next });
  };

  const send = () => {
    const message = text.trim();
    if (!canSend) return;
    setText("");
    isNearBottom.current = true;
    if (question) void controls.answerQuestion(message);
    else if (isBusy) controls.queueMessage(message, mode);
    else void controls.chat(message, mode);
  };

  /** Takes a queued message back into the chat box (above anything already typed) to edit and send again. */
  const editQueued = (id: string) => {
    const item = controls.unqueueMessage(id);
    if (!item) return;
    setText((current) => (current.trim() === "" ? item.text : `${item.text}\n\n${current}`));
    input.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    } else if (event.key === "Tab" && event.shiftKey) {
      event.preventDefault();
      setMode(nextMode(mode));
    } else if (event.key === "ArrowUp" && text === "" && !question) {
      // Like a shell's history: Up in an empty chat box takes back the last queued message.
      const last = state.queue.at(-1);
      if (last) {
        event.preventDefault();
        editQueued(last.id);
      }
    }
  };

  // Follow new content while the user is at the bottom; leave them where they are if they scrolled up to read.
  const contentKey = `${turns.length}:${state.live?.steps.length ?? 0}:${state.live?.reasoning.length ?? 0}:${question?.questionId ?? ""}:${isBusy}`;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && isNearBottom.current && contentKey) element.scrollTop = element.scrollHeight;
  }, [contentKey]);

  // Grow the chat box with its text, up to a limit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the height is measured again whenever the text changes.
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 240)}px`;
  }, [text]);

  useEffect(() => {
    if (question) input.current?.focus();
  }, [question]);

  return (
    <section className="chat" aria-label="Chat">
      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          isNearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        }}
      >
        {turns.length === 0 && !state.live ? (
          <div className="chat-empty">
            <BirdLogo size={44} />
            <h2>What should we build in {projectName}?</h2>
            <p>
              Ask a question, or describe a change. Small changes arrive in a chunk or two for you to review; bigger
              ones start with a plan.
            </p>
            <div className="chat-examples">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="chat-example"
                  onClick={() => {
                    setText(example);
                    input.current?.focus();
                  }}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="chat-transcript">
            {turns.map((turn) => (
              <TurnView
                key={turn.id}
                turn={turn}
                isBusy={isBusy}
                onTakeOffer={(turnId, choice) => void controls.takeOffer(turnId, choice)}
              />
            ))}
            {state.live ? (
              <LiveTurnView
                live={state.live}
                question={question}
                onAnswer={(answer) => void controls.answerQuestion(answer)}
                onOther={() => input.current?.focus()}
              />
            ) : null}
          </div>
        )}
      </div>
      <div className="chat-footer">
        {showError ? (
          <div role="alert" className="chat-banner">
            <Alert size={13} />
            <span>{state.error}</span>
            <button type="button" className="ghost" onClick={controls.dismissError}>
              Dismiss
            </button>
          </div>
        ) : null}
        <DecisionCard harness={harness} {...decision} />
        {state.queue.length > 0 ? (
          <QueuedMessages
            queue={state.queue}
            isPaused={state.queuePaused}
            onEdit={editQueued}
            onRemove={(id) => void controls.unqueueMessage(id)}
            onResume={controls.resumeQueue}
          />
        ) : null}
        <form
          className={`composer${question ? " is-answering" : ""}`}
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <label htmlFor={inputId} className="visually-hidden">
            {question ? "Your answer" : "Message LarkCode"}
          </label>
          <textarea
            id={inputId}
            ref={input}
            value={text}
            rows={1}
            placeholder={composerPlaceholder(harness.phase, mode, question !== undefined, isBusy)}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="composer-bar">
            <ModeMenu mode={mode} onChange={setMode} disabled={isBusy} />
            {mode === "explain" ? (
              <span className="read-only-badge" title="Explain mode changes nothing in the project">
                <Lock size={11} /> Read-only
              </span>
            ) : null}
            <span className="composer-hint">{isBusy && !question ? state.busy : null}</span>
            {willQueue && text.trim() !== "" ? (
              <button
                type="submit"
                className="composer-send is-queue"
                aria-label="Queue message"
                title="Send when LarkCode is free (Enter)"
              >
                <ArrowUp size={15} />
              </button>
            ) : null}
            {willQueue ? (
              <button
                type="button"
                className="composer-send is-stop"
                aria-label="Stop"
                onClick={() => void controls.cancel()}
              >
                <Stop size={14} />
              </button>
            ) : (
              <button
                type="submit"
                className="composer-send"
                aria-label={question ? "Send answer" : "Send"}
                disabled={!canSend}
              >
                <ArrowUp size={15} />
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}
