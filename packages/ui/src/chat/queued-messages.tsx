import { Book, Close, ListPlan, Pencil } from "../icons.js";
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
 * Messages sent while LarkCode was busy, next first. They go one at a time when it is free; each can be taken back
 * into the chat box to edit, or removed. After a failure or Stop the queue waits for Resume.
 */
export function QueuedMessages({ queue, isPaused, onEdit, onRemove, onResume }: Props) {
  return (
    <section className={`chat-queue${isPaused ? " is-paused" : ""}`} aria-label="Queued messages">
      <div className="chat-queue-head">
        <span>
          {isPaused
            ? `Queue paused: ${queue.length === 1 ? "this message waits" : `these ${queue.length} messages wait`} until you resume`
            : `${queue.length} queued · ${queue.length === 1 ? "sends" : "send in order"} when LarkCode is free`}
        </span>
        {isPaused ? (
          <button type="button" className="ghost" onClick={onResume}>
            Resume
          </button>
        ) : null}
      </div>
      <ol>
        {queue.map((item) => (
          <li key={item.id} ref={scrollToShow} className="chat-queue-item">
            <div className="chat-queue-text">
              {item.mode === "plan" ? (
                <span className="chat-mode-tag">
                  <ListPlan size={11} /> Plan
                </span>
              ) : null}
              {item.mode === "explain" ? (
                <span className="chat-mode-tag">
                  <Book size={11} /> Explain
                </span>
              ) : null}
              <PendingAttachments attachments={item.attachments} />
              {item.code ? <CodeSelectionView code={item.code} /> : null}
              <p>{item.text}</p>
            </div>
            <button
              type="button"
              className="ghost chat-queue-button"
              aria-label="Edit queued message"
              title="Edit (moves it back to the chat box)"
              onClick={() => onEdit(item.id)}
            >
              <Pencil size={12} />
            </button>
            <button
              type="button"
              className="ghost chat-queue-button"
              aria-label="Remove queued message"
              title="Remove"
              onClick={() => onRemove(item.id)}
            >
              <Close size={12} />
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
