import { t } from "@larkcode/i18n";
import { useState } from "react";
import { selectionLabel } from "../code-selection.js";
import { Book, ChevronRight, Close, Code, ListPlan, Paperclip, Pencil, TerminalIcon } from "../icons.js";
import type { QueuedMessage } from "../use-session.js";
import { PendingAttachments } from "./attachments.js";
import { CodeSelectionView } from "./code-selection-view.js";
import { scrollToShow } from "./scroll-to-show.js";

type Props = {
  queue: readonly QueuedMessage[];
  isPaused: boolean;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onResume: () => void;
};

/**
 * Messages sent while LarkCode was busy, next first. They go one at a time when it is free. Only their number shows, so
 * the conversation keeps the room, until the user opens the list; there each can be opened, taken back into the chat box
 * to edit, or removed. After a failure or Stop the queue waits for Resume.
 */
export function QueuedMessages({ queue, isPaused, onEdit, onRemove, onResume }: Props) {
  const [isOpen, setOpen] = useState(false);
  return (
    <section
      ref={scrollToShow}
      className={`chat-queue${isPaused ? " is-paused" : ""}${isOpen ? " is-open" : ""}`}
      aria-label={t`Queued messages`}
    >
      <div className="chat-queue-head">
        <button
          type="button"
          className="ghost chat-queue-toggle"
          aria-expanded={isOpen}
          title={isPaused ? t`Waiting until you resume` : t`Sent in order when LarkCode is free`}
          onClick={() => setOpen(!isOpen)}
        >
          <ChevronRight size={12} className="chat-queue-chevron" />
          {t`Queued messages (${queue.length})`}
          {isPaused ? ` · ${t`paused`}` : ""}
        </button>
        {isPaused ? <button type="button" className="ghost" onClick={onResume}>{t`Resume`}</button> : null}
      </div>
      {isOpen ? (
        <ol>
          {queue.map((item) => (
            <QueuedItem key={item.id} item={item} onEdit={() => onEdit(item.id)} onRemove={() => onRemove(item.id)} />
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function QueuedItem({ item, onEdit, onRemove }: { item: QueuedMessage; onEdit: () => void; onRemove: () => void }) {
  const [isOpen, setOpen] = useState(false);
  const { attachments, code } = item;
  return (
    <li ref={scrollToShow} className={`chat-queue-item${isOpen ? " is-open" : ""}`}>
      <div className="chat-queue-text">
        <button
          type="button"
          className="ghost chat-queue-line"
          aria-expanded={isOpen}
          title={isOpen ? t`Show less` : t`Show the whole message`}
          onClick={() => setOpen(!isOpen)}
        >
          {item.mode === "plan" ? (
            <span className="chat-mode-tag">
              <ListPlan size={11} /> {t`Plan`}
            </span>
          ) : null}
          {item.mode === "explain" ? (
            <span className="chat-mode-tag">
              <Book size={11} /> {t`Explain`}
            </span>
          ) : null}
          {!isOpen && attachments.length > 0 ? (
            <span className="chat-queue-extra">
              <Paperclip size={11} />
              <span>{attachments.length === 1 ? attachments[0]?.name : t`${attachments.length} files`}</span>
            </span>
          ) : null}
          {!isOpen && code ? (
            <span className="chat-queue-extra">
              {code.view === "terminal" ? <TerminalIcon size={11} /> : <Code size={11} />}
              <span>{selectionLabel(code)}</span>
            </span>
          ) : null}
          <span className="chat-queue-message">{item.text}</span>
        </button>
        {isOpen ? (
          <>
            <PendingAttachments attachments={attachments} />
            {code ? <CodeSelectionView code={code} /> : null}
          </>
        ) : null}
      </div>
      <button
        type="button"
        className="ghost chat-queue-button"
        aria-label={t`Edit queued message`}
        title={t`Edit (moves it back to the chat box)`}
        onClick={onEdit}
      >
        <Pencil size={12} />
      </button>
      <button
        type="button"
        className="ghost chat-queue-button"
        aria-label={t`Remove queued message`}
        title={t`Remove`}
        onClick={onRemove}
      >
        <Close size={12} />
      </button>
    </li>
  );
}
