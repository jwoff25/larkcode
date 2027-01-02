import { msg, t, textOf } from "@larkcode/i18n";
import type { HarnessView } from "@larkcode/rpc";
import { assertNever, type ChatMode, type OfferChoice, type Phase } from "@larkcode/schema";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BigRequestCards } from "../big-requests.js";
import { BirdLogo } from "../bird-logo.js";
import { ChatGptPlanNote } from "../chatgpt-connection.js";
import { DecisionCard } from "../decision-card.js";
import { FixPlaceCard } from "../fix-place.js";
import { Alert, ArrowUp, Close, Lock, Paperclip, Question, Stop } from "../icons.js";
import { guideFor } from "../phase-actions.js";
import { openReviewQuestions, ReviewQuestionCard } from "../review-question.js";
import { rich } from "../rich.js";
import { useSessionContext } from "../session-context.js";
import { StartOverConfirm, type StartOverTarget, startOverTargets } from "../start-over.js";
import type { ConversationCommand } from "../use-session.js";
import { addAttachments, type PendingAttachment, PendingAttachments, readAttachmentFiles } from "./attachments.js";
import { AttachMenu, ChatContextBar, useChatContext } from "./chat-context.js";
import { CodeSelectionView } from "./code-selection-view.js";
import { ContextMeter } from "./context-meter.js";
import { ModeMenu, nextMode } from "./mode-menu.js";
import { QueuedMessages } from "./queued-messages.js";
import { scrollToShow } from "./scroll-to-show.js";
import type { SlashCommand } from "./slash-commands.js";
import { SlashMenu, slashOptionId } from "./slash-menu.js";
import { LiveTurnView, TurnView } from "./turn-view.js";
import { useSlashMenu } from "./use-slash-menu.js";

/** What the chat box does with the text in `phase`, and what it says while empty. */
export function composerPlaceholder(
  phase: Phase,
  mode: ChatMode,
  hasQuestion: boolean,
  isBusy = false,
  hasAttachments = false,
): string {
  if (hasQuestion) return t`Answer the planner's question…`;
  if (isBusy) return t`Queue a message for when LarkCode is free…`;
  if (hasAttachments) return t`Say what to do with the attached files…`;
  if (mode === "explain") return t`Ask about the HLD, the LLD or the code…`;
  switch (phase) {
    case "SPEC_REVIEW":
      return t`Ask for changes to the HLD…`;
    case "PLAN_REVIEW":
      return t`Ask for changes to the LLD…`;
    case "REPLAN_REVIEW":
      return t`Ask for changes to the updated LLD…`;
    case "SPEC":
    case "DONE":
      return mode === "plan"
        ? t`Describe what to build. LarkCode drafts a High Level Design first…`
        : t`Ask a question or describe a change…`;
    default:
      return t`Ask about this chunk or the LLD…`;
  }
}

/** What a message about selected lines says when the user sends it without typing anything. */
export const DEFAULT_CODE_QUESTION = msg("Explain these lines.");
/** What a message about selected terminal output says when the user sends it without typing anything. */
export const DEFAULT_OUTPUT_QUESTION = msg("Explain this output.");

const EXAMPLES = [
  msg("Explain how this project is organised"),
  msg("Add a --verbose flag to the CLI"),
  msg("Build a small REST API with tests"),
];

type Props = {
  projectName: string;
  /** The project's folder, for what is attached to its chat. */
  projectRoot: string;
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
export function ChatPanel({ projectName, projectRoot, harness, ...decision }: Props) {
  const { state, controls, runAction, runMenuCommand, codeQuestion, askAboutCode, clearCodeQuestion } =
    useSessionContext();
  // The mode is the project's (`chat.json`), not the window's: core enforces explain mode's read-only rule.
  const mode = harness.chatMode;
  const [text, setText] = useState("");
  const [attachments, setAttachmentsState] = useState<PendingAttachment[]>([]);
  // Read by the asynchronous file readers, which finish after later renders.
  const attachmentsRef = useRef<PendingAttachment[]>([]);
  const [attachError, setAttachError] = useState<string | undefined>(undefined);
  const [isDragging, setDragging] = useState(false);
  const chatContext = useChatContext(projectRoot);
  const [isMeterOpen, setMeterOpen] = useState(false);
  /** Where `/new` or a restart command asked to start over from, until the user confirms. */
  const [startingOver, setStartingOver] = useState<StartOverTarget | undefined>(undefined);
  const [isShowingCleared, setShowingCleared] = useState(false);
  const [isAddingRepository, setAddingRepository] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const isNearBottom = useRef(true);
  const inputId = useId();
  const isBusy = state.busy !== undefined;
  const question = state.question;
  // A question in the review of the user's edits waits at the end of the chat, one at a time. Choosing "Other" on it
  // turns the chat box into the answer box until the answer is sent (or the user takes it back).
  const reviewQuestions = state.live ? [] : openReviewQuestions(harness);
  const reviewQuestion = reviewQuestions[0];
  const [answeringItem, setAnsweringItem] = useState<number | undefined>(undefined);
  const answering =
    reviewQuestion !== undefined && answeringItem === reviewQuestion.number && question === undefined && !isBusy
      ? reviewQuestion
      : undefined;
  // An answer may be blank (the planner then decides); a message may not, unless it asks about selected lines. A
  // message sent while busy is queued.
  const hasMessage = text.trim() !== "" || codeQuestion !== undefined;
  const canSend = question !== undefined || (answering ? text.trim() !== "" : hasMessage);
  const willQueue = isBusy && question === undefined;
  const turns = harness.chat;
  // Turns before the conversation was last cleared are out of the way, until the user asks for them.
  const clearedCount = Math.max(
    0,
    turns.findLastIndex((turn) => turn.route === "context" && turn.startsOver === true),
  );
  const shownTurns = isShowingCleared ? turns : turns.slice(clearedCount);
  const lastTurn = turns.at(-1);
  // A failure the chat already shows as the last turn's reply needn't be repeated in the banner.
  const showError =
    state.error !== undefined && !(lastTurn?.outcome === "failed" && lastTurn.reply.at(-1) === state.error);

  // The same function for the panel's whole life, so the saved turns aren't drawn again (see `TurnView`).
  const takeOffer = useRef(controls.takeOffer);
  takeOffer.current = controls.takeOffer;
  const onTakeOffer = useCallback((turnId: string, choice: OfferChoice) => void takeOffer.current(turnId, choice), []);

  /** Switches the chat's mode; resolves true once it is `next`. */
  const setMode = async (next: ChatMode): Promise<boolean> => {
    if (next === mode) return true;
    return !isBusy && controls.run(t`Switching mode`, "session.setChatMode", { mode: next });
  };

  const setAttachments = (next: PendingAttachment[]) => {
    attachmentsRef.current = next;
    setAttachmentsState(next);
  };

  /** Reads and checks files the user picked, dropped or pasted, and adds those that can go with the message. */
  const attach = async (files: readonly File[]) => {
    if (files.length === 0) return;
    const { readable, error } = await readAttachmentFiles(files);
    const added = addAttachments(attachmentsRef.current, readable);
    setAttachments(added.attachments);
    setAttachError(error ?? added.error);
    input.current?.focus();
  };

  const runConversationCommand = (command: ConversationCommand) => {
    if (command.name === "clear") setShowingCleared(false);
    const typed = command.name === "compact" && command.focus ? t`/compact ${command.focus}` : `/${command.name}`;
    if (isBusy) controls.queueConversationCommand(typed, mode, command);
    else void controls.runConversationCommand(command);
  };

  const runSlashCommand = async ({ effect }: SlashCommand, argument: string): Promise<void> => {
    isNearBottom.current = true;
    switch (effect.type) {
      case "chat":
        if (effect.command === "clear") runConversationCommand({ name: "clear" });
        else runConversationCommand({ name: "compact", ...(argument ? { focus: argument } : {}) });
        return;
      case "context":
        setMeterOpen(true);
        return;
      case "mode":
        if ((await setMode(effect.mode)) && argument !== "") sendMessage(argument, effect.mode);
        return;
      case "action": {
        const asksReason = guideFor(harness.phase).actions.some((a) => a.id === "reject" && a.asksReason);
        if (effect.id === "reject" && argument === "" && asksReason) decision.setRejecting(true);
        else if (effect.id === "reexplain" && argument !== "")
          await controls.run(t`Explaining the chunk again`, "session.reexplain", { focus: argument });
        else await runAction(effect.id, argument === "" ? {} : { reason: argument });
        return;
      }
      case "start-over":
        setStartingOver(effect.target);
        return;
      case "open":
        runMenuCommand(effect.command);
        return;
      case "stop":
        await controls.cancel();
        return;
      case "help":
        setText("/");
        input.current?.focus();
        return;
      default:
        assertNever(effect);
    }
  };

  const slash = useSlashMenu({
    text,
    setText,
    harness,
    isBusy,
    isEnabled: question === undefined && answering === undefined,
    onRun: (command, argument) => void runSlashCommand(command, argument),
  });

  const activeCommand = slash.commands[slash.activeIndex];

  const send = () => {
    const message = text.trim();
    if (!canSend || slash.submit()) return;
    setText("");
    isNearBottom.current = true;
    // An answer to the planner is text only: attached files wait in the box for the next message.
    if (question) {
      void controls.answerQuestion(message);
      return;
    }
    // So is an answer to a review question; it is never blank.
    if (answering) {
      setAnsweringItem(undefined);
      void controls.run(t`Recording your answer`, "session.answerReviewItem", {
        item: answering.number,
        text: message,
      });
      return;
    }
    sendMessage(message, mode);
  };

  /** Sends `message` with whatever is attached, or queues it while LarkCode works. */
  const sendMessage = (message: string, messageMode: ChatMode) => {
    const extras = { attachments: attachmentsRef.current, code: codeQuestion };
    setAttachments([]);
    setAttachError(undefined);
    clearCodeQuestion();
    const said =
      message !== ""
        ? message
        : codeQuestion?.view === "terminal"
          ? textOf(DEFAULT_OUTPUT_QUESTION)
          : textOf(DEFAULT_CODE_QUESTION);
    if (isBusy) controls.queueMessage(said, messageMode, extras);
    else void controls.chat(said, messageMode, extras);
  };

  /** Takes a queued message back into the chat box (above anything already typed) to edit and send again. */
  const editQueued = (id: string) => {
    const item = controls.unqueueMessage(id);
    if (!item) return;
    setText((current) => (current.trim() === "" ? item.text : `${item.text}\n\n${current}`));
    setAttachments([...item.attachments, ...attachmentsRef.current]);
    if (item.code) askAboutCode(item.code);
    input.current?.focus();
  };

  // Pasted files (a screenshot, a copied image) are attached. Text that comes with them, as when copying from an
  // editor or a web page, is pasted as text instead.
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0 || event.clipboardData.types.includes("text/plain")) return;
    event.preventDefault();
    void attach(files);
  };

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes(t`Files`);
  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };
  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragging(false);
  };
  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    setDragging(false);
    void attach([...event.dataTransfer.files]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slash.onKeyDown(event)) return;
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    } else if (event.key === "Escape" && answering) {
      event.preventDefault();
      setAnsweringItem(undefined);
    } else if (event.key === "Tab" && event.shiftKey) {
      event.preventDefault();
      void setMode(nextMode(mode));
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
  const placeQuestions = harness.waitingFixes.filter((fix) => fix.asksPlace);
  const contentKey = `${turns.length}:${state.live?.steps.map((step) => step.text).join("\n").length ?? 0}:${state.live?.reasoning.length ?? 0}:${question?.questionId ?? ""}:${reviewQuestion?.number ?? ""}:${isBusy}`;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && isNearBottom.current && contentKey) element.scrollTop = element.scrollHeight;
  }, [contentKey]);

  // What waits above the chat box (a card, the queue) takes its height from the conversation: keep the end in view.
  useEffect(() => {
    const element = scroller.current;
    // jsdom has no ResizeObserver.
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (isNearBottom.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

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

  // Lines chosen in a code panel wait here for the question about them.
  useEffect(() => {
    if (codeQuestion) input.current?.focus();
  }, [codeQuestion]);

  return (
    <section
      className={`chat${isDragging ? " is-dropping" : ""}`}
      aria-label={t`Chat`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {isDragging ? (
        <div className="chat-drop-hint" aria-hidden="true">
          <Paperclip size={18} /> {t`Drop images or text files to attach them`}
        </div>
      ) : null}
      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          isNearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        }}
      >
        {turns.length === 0 && !state.live && !reviewQuestion ? (
          <div className="chat-empty">
            <BirdLogo size={44} />
            <h2>{rich`What should we build in ${projectName}?`}</h2>
            <p>{t`Ask a question, or describe a change. Small changes arrive in a chunk or two for you to review; bigger ones start with a plan.`}</p>
            <div className="chat-examples">
              {EXAMPLES.map((example) => textOf(example)).map((example) => (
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
            {clearedCount > 0 && !isShowingCleared ? (
              <button type="button" className="ghost chat-show-cleared" onClick={() => setShowingCleared(true)}>
                {clearedCount === 1 ? t`Show 1 earlier message` : t`Show ${clearedCount} earlier messages`}
              </button>
            ) : null}
            {shownTurns.map((turn) => (
              <TurnView
                key={turn.id}
                turn={turn}
                canTakeOffer={turn.offer?.status === "open" && !isBusy}
                onTakeOffer={onTakeOffer}
              />
            ))}
            {reviewQuestion ? (
              <ReviewQuestionCard
                key={reviewQuestion.number}
                question={reviewQuestion}
                count={reviewQuestions.length}
                showsEdit={false}
                other={{
                  isAnswering: answering !== undefined,
                  onOther: () => {
                    setAnsweringItem(answering ? undefined : reviewQuestion.number);
                    input.current?.focus();
                  },
                }}
              />
            ) : null}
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
      {/* Takes part of the chat at most and scrolls, so the conversation and the chat box always stay in view. */}
      <div className="chat-pending">
        {showError ? (
          <div key={state.error} ref={scrollToShow} role="alert" className="chat-banner">
            <Alert size={13} />
            <span>{state.error}</span>
            <button type="button" className="ghost" onClick={controls.dismissError}>{t`Dismiss`}</button>
          </div>
        ) : null}
        {placeQuestions.map((fix) => (
          <FixPlaceCard key={fix.id} fix={fix} />
        ))}
        <BigRequestCards projectRoot={projectRoot} />
        <DecisionCard projectRoot={projectRoot} harness={harness} {...decision} />
        {startingOver && startOverTargets(harness).includes(startingOver) ? (
          <section ref={scrollToShow} className="decision-card" aria-label={t`Start fresh`}>
            <StartOverConfirm
              target={startingOver}
              disabled={isBusy || mode === "explain"}
              onClose={() => setStartingOver(undefined)}
            />
          </section>
        ) : null}
        {state.queue.length > 0 ? (
          <QueuedMessages
            queue={state.queue}
            isPaused={state.queuePaused}
            onEdit={editQueued}
            onRemove={(id) => void controls.unqueueMessage(id)}
            onResume={controls.resumeQueue}
          />
        ) : null}
      </div>
      <div className="chat-footer">
        <form
          className={`composer${question || answering ? " is-answering" : ""}`}
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          {slash.commands.length > 0 ? (
            <SlashMenu
              id={slash.menuId}
              commands={slash.commands}
              activeIndex={slash.activeIndex}
              onHover={slash.setActiveIndex}
              onPick={(command) => slash.run(command)}
            />
          ) : null}
          {answering ? (
            <div className="code-selection review-answer-chip">
              <span className="review-answer-chip-text">
                <Question size={12} /> {t`Answering LarkCode's question about your edit`}
              </span>
              <button
                type="button"
                className="ghost attachment-remove"
                aria-label={t`Don't answer in the chat box`}
                onClick={() => setAnsweringItem(undefined)}
              >
                <Close size={12} />
              </button>
            </div>
          ) : null}
          <ChatContextBar
            chatContext={chatContext}
            isAddingRepository={isAddingRepository}
            onDoneAddingRepository={() => {
              setAddingRepository(false);
              input.current?.focus();
            }}
          />
          {codeQuestion ? <CodeSelectionView code={codeQuestion} onRemove={clearCodeQuestion} /> : null}
          <PendingAttachments
            attachments={attachments}
            onRemove={(key) => setAttachments(attachmentsRef.current.filter((a) => a.key !== key))}
          />
          {attachError ? (
            <p role="alert" className="attachment-error">
              <Alert size={12} />
              <span>{attachError}</span>
              <button type="button" className="ghost" onClick={() => setAttachError(undefined)}>{t`Dismiss`}</button>
            </p>
          ) : null}
          {slash.problem ? (
            <p role="alert" className="attachment-error">
              <Alert size={12} />
              <span>{slash.problem}</span>
              <button type="button" className="ghost" onClick={slash.dismissProblem}>{t`Dismiss`}</button>
            </p>
          ) : null}
          <label htmlFor={inputId} className="visually-hidden">
            {question || answering ? t`Your answer` : t`Message LarkCode`}
          </label>
          <textarea
            id={inputId}
            ref={input}
            value={text}
            rows={1}
            spellCheck
            placeholder={
              answering
                ? t`Say what this edit is, in your own words…`
                : codeQuestion && !question
                  ? codeQuestion.view === "terminal"
                    ? t`Ask about the selected output, or send to have it explained…`
                    : t`Ask about the selected lines, or send to have them explained…`
                  : composerPlaceholder(harness.phase, mode, question !== undefined, isBusy, attachments.length > 0)
            }
            aria-autocomplete="list"
            aria-controls={activeCommand ? slash.menuId : undefined}
            aria-activedescendant={activeCommand ? slashOptionId(slash.menuId, activeCommand) : undefined}
            onChange={(event) => {
              setText(event.target.value);
              slash.reset();
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          <div className="composer-bar">
            <input
              ref={filePicker}
              type="file"
              multiple
              hidden
              aria-label={t`Choose files to attach`}
              onChange={(event) => {
                const files = [...(event.currentTarget.files ?? [])];
                // Cleared so picking the same file again still counts as a change.
                event.currentTarget.value = "";
                void attach(files);
              }}
            />
            <AttachMenu
              onFiles={() => filePicker.current?.click()}
              onFolder={() => void chatContext.attachFolder()}
              onRepository={() => setAddingRepository(true)}
            />
            <ModeMenu mode={mode} onChange={(next) => void setMode(next)} disabled={isBusy} />
            {mode === "explain" ? (
              <span className="read-only-badge" title={t`Explain mode changes nothing in the project`}>
                <Lock size={11} /> {t`Read-only`}
              </span>
            ) : null}
            <span className="composer-hint">{isBusy && !question ? state.busy : null}</span>
            <ContextMeter harness={harness} isOpen={isMeterOpen} setOpen={setMeterOpen} />
            {willQueue && hasMessage ? (
              <button
                type="submit"
                className="composer-send is-queue"
                aria-label={t`Queue message`}
                title={t`Send when LarkCode is free (Enter)`}
              >
                <ArrowUp size={15} />
              </button>
            ) : null}
            {willQueue ? (
              <button
                type="button"
                className="composer-send is-stop"
                aria-label={t`Stop`}
                onClick={() => void controls.cancel()}
              >
                <Stop size={14} />
              </button>
            ) : (
              <button
                type="submit"
                className="composer-send"
                aria-label={question || answering ? t`Send answer` : t`Send`}
                disabled={!canSend}
              >
                <ArrowUp size={15} />
              </button>
            )}
          </div>
        </form>
        <ChatGptPlanNote settings={harness.settings} />
      </div>
    </section>
  );
}
