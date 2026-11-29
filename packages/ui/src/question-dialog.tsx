import { type FormEvent, useId, useState } from "react";
import type { PendingQuestion } from "./use-session.js";

type Props = {
  question: PendingQuestion;
  onAnswer: (answer: string) => void;
};

/** One of the planner's clarifying questions about the request. Skipping lets the planner assume. */
export function QuestionDialog({ question, onAnswer }: Props) {
  const [answer, setAnswer] = useState("");
  const titleId = useId();
  const fieldId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onAnswer(answer.trim());
  };
  return (
    <div className="dialog-backdrop">
      <form role="dialog" aria-modal="true" aria-labelledby={titleId} className="dialog" onSubmit={submit}>
        <h2 id={titleId}>The planner has a question</h2>
        <label htmlFor={fieldId}>{question.question}</label>
        <textarea id={fieldId} rows={3} value={answer} onChange={(event) => setAnswer(event.target.value)} />
        <div className="actions">
          <button type="submit" className="primary">
            Answer
          </button>
          <button type="button" onClick={() => onAnswer("")}>
            Skip
          </button>
        </div>
      </form>
    </div>
  );
}
