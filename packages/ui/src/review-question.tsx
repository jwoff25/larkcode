import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { HarnessView } from "@larkcode/rpc";
import type { EditCategory, ReviewItem } from "@larkcode/schema";
import { EditCategorySchema } from "@larkcode/schema";
import { type FormEvent, useId, useState } from "react";
import { InlineMarkdown, Markdown } from "./chat/markdown.js";
import { Pencil, Question } from "./icons.js";
import { PatchView } from "./patch-view.js";
import { useHarness, useSessionContext } from "./session-context.js";

type AmbiguousItem = Extract<ReviewItem, { category: "ambiguous" }>;

/** A question in the review of the user's edits, with its 1-based item number. */
export interface ReviewQuestion {
  number: number;
  item: AmbiguousItem;
}

/** How each kind of edit reads as an answer to "This edit is…". */
export const ANSWER_LABELS: Readonly<Record<EditCategory, Message>> = {
  partial: msg("Unfinished work"),
  bug: msg("A bug"),
  style: msg("A style preference"),
  "early-work": msg("Work from a later chunk"),
  "direction-change": msg("A change of direction"),
};

/** The questions in the review that still wait for the user, in item order. */
export function openReviewQuestions(harness: HarnessView): ReviewQuestion[] {
  const { review, pendingReviewItems } = harness;
  if (!review) return [];
  return pendingReviewItems.flatMap((number) => {
    const item = review.items[number - 1];
    return item?.category === "ambiguous" ? [{ number, item }] : [];
  });
}

/**
 * The kinds of edit the user can pick for a question, LarkCode's guess first. Work from a later chunk is only offered
 * while a later chunk is still to do (or when it is the guess), as core refuses it otherwise.
 */
export function answerOptions(harness: HarnessView, item: AmbiguousItem): EditCategory[] {
  const guess = item.guess?.category;
  const index = harness.plan.chunks.findIndex((chunk) => chunk.id === harness.chunkId);
  const hasLaterChunk = harness.plan.chunks
    .slice(index + 1)
    .some((chunk) => chunk.status === "pending" || chunk.status === "partial");
  const options = EditCategorySchema.options.filter(
    (category) => category !== "early-work" || hasLaterChunk || guess === "early-work",
  );
  return guess === undefined ? options : [guess, ...options.filter((category) => category !== guess)];
}

type Props = {
  question: ReviewQuestion;
  /** How many questions are open, to say which one this is when there are several. */
  count: number;
  /**
   * Moves to the chat box to type an answer of the user's own, with whether it is answering now. Without it, the
   * card has its own box for that.
   */
  other?: { isAnswering: boolean; onOther: () => void };
  /** Shows the edit itself. The Review panel does; the chat keeps it behind a toggle. */
  showsEdit: boolean;
};

/**
 * A question LarkCode has about one of the user's edits: the kinds of edit as choices (its guess first), and "Other"
 * to say what the edit is in the user's own words.
 */
export function ReviewQuestionCard({ question, count, other, showsEdit }: Props) {
  const { controls } = useSessionContext();
  const { harness, isBusy } = useHarness();
  const [isTyping, setTyping] = useState(false);
  const [isEditShown, setEditShown] = useState(false);
  const { number, item } = question;
  const isDisabled = isBusy || harness.chatMode === "explain";
  const hunks = harness.review?.hunks.filter((hunk) => item.hunks.includes(hunk.id)) ?? [];
  const answer = (category: EditCategory) =>
    void controls.run(t`Recording your answer`, "session.answerReviewItem", { item: number, category });
  const isOtherActive = other ? other.isAnswering : isTyping;
  const label = count > 1 ? t`Question about your edits (item ${number})` : t`Question about your edits`;
  return (
    <section className="chat-question review-question" aria-label={label}>
      <div className="chat-question-label">
        <Question size={12} /> {label}
      </div>
      <p className="review-question-summary">
        <InlineMarkdown text={item.summary} />
      </p>
      <div className="markdown chat-question-text">
        <Markdown text={item.question} />
      </div>
      {showsEdit ? (
        hunks.map((hunk) => <PatchView key={hunk.id} file={hunk.file} patch={hunk.patch} />)
      ) : (
        <>
          <button
            type="button"
            className="ghost review-question-toggle"
            aria-expanded={isEditShown}
            onClick={() => setEditShown(!isEditShown)}
          >
            {isEditShown ? t`Hide the edit` : t`Show the edit (${[...new Set(hunks.map((h) => h.file))].join(", ")})`}
          </button>
          {isEditShown ? hunks.map((hunk) => <PatchView key={hunk.id} file={hunk.file} patch={hunk.patch} />) : null}
        </>
      )}
      <div className="review-question-prompt">{t`This edit is…`}</div>
      <ol className="question-options">
        {answerOptions(harness, item).map((category, i) => (
          <li key={category}>
            <button type="button" className="question-option" disabled={isDisabled} onClick={() => answer(category)}>
              <span className="question-option-key" aria-hidden="true">
                {i + 1}
              </span>
              <span>{textOf(ANSWER_LABELS[category])}</span>
              {item.guess?.category === category ? (
                <span className="review-question-guess">{t`LarkCode's guess`}</span>
              ) : null}
            </button>
          </li>
        ))}
        <li>
          <button
            type="button"
            className={`question-option is-other${isOtherActive ? " is-active" : ""}`}
            disabled={isDisabled}
            aria-pressed={isOtherActive}
            onClick={() => (other ? other.onOther() : setTyping(!isTyping))}
          >
            <span className="question-option-key" aria-hidden="true">
              <Pencil size={11} />
            </span>
            <span>{t`Other (say it in your own words)`}</span>
          </button>
        </li>
      </ol>
      {!other && isTyping ? (
        <OwnAnswerForm number={number} disabled={isDisabled} onCancel={() => setTyping(false)} />
      ) : (
        <p className="chat-hint">
          {other?.isAnswering
            ? t`Type what this edit is in the chat box below, and LarkCode reviews it again with your answer.`
            : t`Pick one, or choose Other to say what you meant.`}
        </p>
      )}
    </section>
  );
}

/** A box for the user's own answer, for a question card that isn't next to the chat box. */
function OwnAnswerForm({ number, disabled, onCancel }: { number: number; disabled: boolean; onCancel: () => void }) {
  const { controls } = useSessionContext();
  const [text, setText] = useState("");
  const id = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === "") return;
    void controls.run(t`Recording your answer`, "session.answerReviewItem", { item: number, text: text.trim() });
  };
  return (
    <form className="review-question-own" onSubmit={submit}>
      <label htmlFor={id}>{t`What is this edit?`}</label>
      <textarea
        id={id}
        rows={2}
        value={text}
        placeholder={t`For example: I'm halfway through renaming these, finish the rest`}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="review-question-own-actions">
        <button type="submit" className="primary" disabled={disabled || text.trim() === ""}>{t`Answer`}</button>
        <button type="button" className="ghost" onClick={onCancel}>{t`Cancel`}</button>
      </div>
    </form>
  );
}
