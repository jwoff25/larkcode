import type { QuizQuestionPrompt, QuizRoundView } from "@larkcode/rpc";
import { chunkName, type QuizQuestion, type QuizResult, type Verdict } from "@larkcode/schema";
import { type FormEvent, useId, useState } from "react";
import { InlineMarkdown, Markdown } from "../chat/markdown.js";
import { useHarness, useSessionContext } from "../session-context.js";

const VERDICT_LABELS: Readonly<Record<Verdict, string>> = {
  correct: "Right",
  incorrect: "Not quite",
};

/**
 * The quiz on the presented chunk: start it, pick an answer to each multiple-choice question of the open round, and
 * see each graded round with what was right and why. After a failed round, new questions come with what was missed
 * explained again.
 */
export function QuizPanel() {
  const { harness, isBusy } = useHarness();
  const { controls } = useSessionContext();
  const { quiz, presented, phase } = harness;
  if (!quiz || !presented) {
    return (
      <div className="panel">
        <p className="muted">When a chunk is presented, its quiz appears here.</p>
      </div>
    );
  }
  const rounds = quiz.rounds;
  const last = rounds.at(-1);
  const earlier = rounds.slice(0, -1);
  const startQuiz = () => void controls.run("Writing the quiz", "session.startQuiz", {});
  // Only needed when a stopped run left a passed quiz at QUIZ; skipping a passed quiz just moves on.
  const continueToDecision = () => void controls.run("Moving on", "session.skipQuiz", {});

  return (
    <div className="panel quiz">
      <h2>
        Quiz on “<InlineMarkdown text={chunkName(harness.plan, presented.chunk.id)} />”
      </h2>
      {earlier.map((round, i) =>
        round.graded ? (
          <details key={round.questions[0]?.prompt}>
            <summary>
              Round {i + 1}: {percent(round.result.score)}
            </summary>
            <GradedRound questions={round.questions} result={round.result} />
          </details>
        ) : null,
      )}
      {last === undefined ? (
        phase === "QUIZ" ? (
          <>
            <p>
              A few questions to check you understand the chunk
              {quiz.mode === "gated" ? `; you need ${percent(quiz.passThreshold)} to go on.` : ". You can skip it."}
            </p>
            <button type="button" disabled={isBusy} onClick={startQuiz}>
              Take the quiz
            </button>
          </>
        ) : (
          <p className="muted">
            {quiz.mode === "off" ? "Quizzes are off for this project." : "No quiz was taken on this chunk."}
          </p>
        )
      ) : (
        <LastRound
          key={rounds.length}
          round={last}
          number={rounds.length}
          passThreshold={quiz.passThreshold}
          canRetry={phase === "QUIZ"}
          onRetry={startQuiz}
          onContinue={continueToDecision}
        />
      )}
    </div>
  );
}

type LastRoundProps = {
  round: QuizRoundView;
  number: number;
  passThreshold: number;
  /** True while the session is at QUIZ, so the round's outcome still needs acting on. */
  canRetry: boolean;
  onRetry: () => void;
  onContinue: () => void;
};

function LastRound({ round, number, passThreshold, canRetry, onRetry, onContinue }: LastRoundProps) {
  const { isBusy } = useHarness();
  return (
    <section aria-label={`Round ${number}`}>
      {number > 1 ? <h3>Round {number}</h3> : null}
      {round.reexplanation ? (
        <div className="reexplanation">
          <h3>What you missed, explained another way</h3>
          <div className="markdown">
            <Markdown text={round.reexplanation} />
          </div>
        </div>
      ) : null}
      {round.graded ? (
        <>
          <p>
            <strong>
              {round.result.passed ? "Passed" : "Not passed yet"}: {percent(round.result.score)}
            </strong>{" "}
            <span className="muted">({percent(passThreshold)} passes)</span>
          </p>
          <GradedRound questions={round.questions} result={round.result} />
          {canRetry ? (
            round.result.passed ? (
              <button type="button" disabled={isBusy} onClick={onContinue}>
                Go to your decision
              </button>
            ) : (
              <button type="button" disabled={isBusy} onClick={onRetry}>
                New questions
              </button>
            )
          ) : null}
        </>
      ) : (
        <AnswerForm questions={round.questions} />
      )}
    </section>
  );
}

function AnswerForm({ questions }: { questions: readonly QuizQuestionPrompt[] }) {
  const { controls } = useSessionContext();
  const { isBusy } = useHarness();
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ""));
  const isComplete = answers.every((answer) => answer.trim() !== "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isComplete) return;
    void controls.run("Grading your answers", "session.submitQuiz", { answers });
  };
  return (
    <form className="quiz-form" onSubmit={submit}>
      <ol>
        {questions.map((question, i) => (
          <li key={question.prompt}>
            <QuestionInput
              question={question}
              value={answers[i] ?? ""}
              disabled={isBusy}
              onChange={(value) => setAnswers((current) => current.map((a, j) => (j === i ? value : a)))}
            />
          </li>
        ))}
      </ol>
      <button type="submit" className="primary" disabled={isBusy || !isComplete}>
        Check my answers
      </button>
    </form>
  );
}

type QuestionInputProps = {
  question: QuizQuestionPrompt;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
};

function QuestionInput({ question, value, disabled, onChange }: QuestionInputProps) {
  const id = useId();
  return (
    <fieldset>
      <legend>
        <InlineMarkdown text={question.prompt} />
      </legend>
      {question.code === null ? null : <pre className="code">{numbered(question.code)}</pre>}
      {question.choices.map((choice, i) => {
        const letter = choiceLetter(i);
        return (
          <label key={choice} className="choice">
            <input
              type="radio"
              name={id}
              value={letter}
              checked={value === letter}
              disabled={disabled}
              onChange={() => onChange(letter)}
            />{" "}
            {letter}) <InlineMarkdown text={choice} />
          </label>
        );
      })}
    </fieldset>
  );
}

function GradedRound({ questions, result }: { questions: readonly QuizQuestion[]; result: QuizResult }) {
  return (
    <ol className="quiz-results">
      {questions.map((question, i) => {
        const answer = result.answers[i];
        if (!answer) return null;
        return (
          <li key={question.prompt}>
            <span className={`badge verdict-${answer.verdict}`}>{VERDICT_LABELS[answer.verdict]}</span>{" "}
            <strong>
              <InlineMarkdown text={question.prompt} />
            </strong>
            {question.code === null ? null : <pre className="code">{numbered(question.code)}</pre>}
            <p>
              Your answer:{" "}
              <span className="prose">
                {answer.response}){" "}
                <InlineMarkdown text={question.choices[answer.response.charCodeAt(0) - 65]?.text ?? ""} />
              </span>
            </p>
            <div className="markdown">
              <Markdown text={answer.feedback} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function choiceLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

function numbered(code: string): string {
  const lines = code.replace(/\n$/, "").split("\n");
  const width = String(lines.length).length;
  return lines.map((line, i) => `${String(i + 1).padStart(width)} | ${line}`).join("\n");
}
