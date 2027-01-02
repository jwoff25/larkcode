import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { ChunkFile, QuizQuestionPrompt, QuizRoundView } from "@larkcode/rpc";
import { chunkName, type QuizQuestion, type QuizResult, type Verdict } from "@larkcode/schema";
import { type FormEvent, useId, useState } from "react";
import { InlineMarkdown, Markdown, RichText } from "../chat/markdown.js";
import { CodeBlock } from "../code-block.js";
import { rich } from "../rich.js";
import { useHarness, useSessionContext } from "../session-context.js";

const VERDICT_LABELS: Readonly<Record<Verdict, Message>> = {
  correct: msg("Right"),
  incorrect: msg("Not quite"),
};

/** Extensions that say what language a chunk is written in; docs and config don't. */
const NOT_CODE = new Set(["md", "markdown", "txt", "json", "lock", "yml", "yaml", "toml", "ini", "env", "gitignore"]);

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
        <p className="muted">{t`When a chunk is presented, its quiz appears here.`}</p>
      </div>
    );
  }
  const rounds = quiz.rounds;
  const last = rounds.at(-1);
  const earlier = rounds.slice(0, -1);
  const lang = chunkLanguage(presented.files);
  const startQuiz = () => void controls.run(t`Writing the quiz`, "session.startQuiz", {});
  // Only needed when a stopped run left a passed quiz at QUIZ; skipping a passed quiz just moves on.
  const continueToDecision = () => void controls.run(t`Moving on`, "session.skipQuiz", {});

  return (
    <div className="panel quiz doc">
      <header className="doc-head">
        <p className="doc-eyebrow">{t`Quiz`}</p>
        <h2>
          <InlineMarkdown text={chunkName(harness.plan, presented.chunk.id)} />
        </h2>
      </header>
      {earlier.map((round, i) =>
        round.graded ? (
          <details key={round.questions[0]?.prompt} className="quiz-earlier">
            <summary>{rich`Round ${i + 1}: ${percent(round.result.score)}`}</summary>
            <GradedRound questions={round.questions} result={round.result} lang={lang} />
          </details>
        ) : null,
      )}
      {last === undefined ? (
        phase === "QUIZ" ? (
          <div className="quiz-intro">
            <p>{rich`A few questions to check you understand the chunk${quiz.mode === "gated" ? t`; you need ${percent(quiz.passThreshold)} to go on.` : t`. You can skip it.`}`}</p>
            <button type="button" className="primary" disabled={isBusy} onClick={startQuiz}>{t`Take the quiz`}</button>
          </div>
        ) : (
          <p className="muted">
            {quiz.mode === "off" ? t`Quizzes are off for this project.` : t`No quiz was taken on this chunk.`}
          </p>
        )
      ) : (
        <LastRound
          key={rounds.length}
          round={last}
          number={rounds.length}
          passThreshold={quiz.passThreshold}
          lang={lang}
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
  lang: string | undefined;
  /** True while the session is at QUIZ, so the round's outcome still needs acting on. */
  canRetry: boolean;
  onRetry: () => void;
  onContinue: () => void;
};

function LastRound({ round, number, passThreshold, lang, canRetry, onRetry, onContinue }: LastRoundProps) {
  const { isBusy } = useHarness();
  return (
    <section aria-label={t`Round ${number}`} className="quiz-round">
      {number > 1 ? <h3>{rich`Round ${number}`}</h3> : null}
      {round.reexplanation ? (
        <div className="reexplanation">
          <h3>{t`What you missed, explained another way`}</h3>
          <div className="markdown">
            <Markdown text={round.reexplanation} reflowCode />
          </div>
        </div>
      ) : null}
      {round.graded ? (
        <>
          <ScoreBanner result={round.result} passThreshold={passThreshold} />
          <GradedRound questions={round.questions} result={round.result} lang={lang} />
          {canRetry ? (
            <div className="quiz-actions">
              {round.result.passed ? (
                <button
                  type="button"
                  className="primary"
                  disabled={isBusy}
                  onClick={onContinue}
                >{t`Go to your decision`}</button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={isBusy}
                  onClick={onRetry}
                >{t`New questions`}</button>
              )}
            </div>
          ) : null}
        </>
      ) : (
        <AnswerForm questions={round.questions} lang={lang} />
      )}
    </section>
  );
}

function ScoreBanner({ result, passThreshold }: { result: QuizResult; passThreshold: number }) {
  const right = result.answers.filter((answer) => answer.verdict === "correct").length;
  return (
    <div className={`quiz-score ${result.passed ? "is-passed" : "is-failed"}`}>
      <p>
        <strong>
          {result.passed ? t`Passed` : t`Not passed yet`}: {percent(result.score)}
        </strong>{" "}
        <span className="muted">{rich`(${right} of ${result.answers.length} right; ${percent(passThreshold)} passes)`}</span>
      </p>
      <div className="quiz-meter" aria-hidden="true">
        <span className="quiz-meter-fill" style={{ width: percent(result.score) }} />
        <span className="quiz-meter-mark" style={{ left: percent(passThreshold) }} />
      </div>
    </div>
  );
}

function AnswerForm({ questions, lang }: { questions: readonly QuizQuestionPrompt[]; lang: string | undefined }) {
  const { controls } = useSessionContext();
  const { isBusy } = useHarness();
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ""));
  const answered = answers.filter((answer) => answer.trim() !== "").length;
  const isComplete = answered === questions.length;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isComplete) return;
    void controls.run(t`Grading your answers`, "session.submitQuiz", { answers });
  };
  return (
    <form className="quiz-form" onSubmit={submit}>
      <ol className="quiz-questions">
        {questions.map((question, i) => (
          <li key={question.prompt} className="quiz-question">
            <QuestionInput
              question={question}
              number={i + 1}
              total={questions.length}
              lang={lang}
              value={answers[i] ?? ""}
              disabled={isBusy}
              onChange={(value) => setAnswers((current) => current.map((a, j) => (j === i ? value : a)))}
            />
          </li>
        ))}
      </ol>
      <div className="quiz-actions">
        <span className="muted">{rich`${answered} of ${questions.length} answered`}</span>
        <button type="submit" className="primary" disabled={isBusy || !isComplete}>{t`Check my answers`}</button>
      </div>
    </form>
  );
}

type QuestionInputProps = {
  question: QuizQuestionPrompt;
  number: number;
  total: number;
  lang: string | undefined;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
};

function QuestionInput({ question, number, total, lang, value, disabled, onChange }: QuestionInputProps) {
  const id = useId();
  return (
    <fieldset aria-labelledby={`${id}-prompt`}>
      <p className="quiz-question-head">{rich`Question ${number} of ${total}`}</p>
      <div id={`${id}-prompt`} className="quiz-prompt">
        <RichText text={question.prompt} reflowCode />
      </div>
      {question.code === null ? null : <QuizCode code={question.code} lang={lang} />}
      <div className="quiz-choices">
        {question.choices.map((choice, i) => {
          const letter = choiceLetter(i);
          return (
            <label key={choice} className={`quiz-choice${value === letter ? " is-picked" : ""}`}>
              <input
                type="radio"
                name={id}
                value={letter}
                checked={value === letter}
                disabled={disabled}
                onChange={() => onChange(letter)}
              />
              <span className="quiz-letter">
                {letter}
                <span className="visually-hidden">)</span>
              </span>{" "}
              <span className="quiz-choice-text">
                <RichText text={choice} reflowCode />
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** A question's snippet: numbered, since questions name its lines, so its lines are never moved. */
function QuizCode({ code, lang }: { code: string; lang: string | undefined }) {
  return <CodeBlock code={code} lang={lang} numbered keepLines reflow className="md-code quiz-code" />;
}

type GradedRoundProps = { questions: readonly QuizQuestion[]; result: QuizResult; lang: string | undefined };

/** Every question of a graded round with each choice marked: the one picked, the right one, and why. */
function GradedRound({ questions, result, lang }: GradedRoundProps) {
  return (
    <ol className="quiz-questions quiz-results">
      {questions.map((question, i) => {
        const answer = result.answers[i];
        if (!answer) return null;
        const picked = answer.response.charCodeAt(0) - 65;
        return (
          <li key={question.prompt} className={`quiz-question verdict-${answer.verdict}`}>
            <p className="quiz-question-head">
              <span className={`badge verdict-badge verdict-${answer.verdict}`}>
                {textOf(VERDICT_LABELS[answer.verdict])}
              </span>
              <span className="quiz-concept">{question.concept}</span>
            </p>
            <div className="quiz-prompt">
              <RichText text={question.prompt} reflowCode />
            </div>
            {question.code === null ? null : <QuizCode code={question.code} lang={lang} />}
            <ul className="quiz-choices is-graded">
              {question.choices.map((choice, j) => {
                const isRight = j === question.correct;
                const isPicked = j === picked;
                if (!isRight && !isPicked) return null;
                return (
                  <li
                    key={choice.text}
                    className={`quiz-choice${isPicked ? " is-picked" : ""}${isRight ? " is-right" : " is-wrong"}`}
                  >
                    <span className="quiz-letter">
                      {choiceLetter(j)}
                      <span className="visually-hidden">)</span>
                    </span>{" "}
                    <div className="quiz-choice-text">
                      <span className="quiz-choice-tag">
                        {isPicked ? (isRight ? t`Your answer, right` : t`Your answer`) : t`Right answer`}
                      </span>
                      <RichText text={choice.text} reflowCode />
                      {isPicked && !isRight ? (
                        <div className="markdown quiz-why">
                          <Markdown text={choice.why} reflowCode />
                        </div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="markdown quiz-explanation">
              <Markdown text={question.explanation} reflowCode />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The language most of the chunk's code is in, so its quiz snippets are highlighted and laid out as that. */
function chunkLanguage(files: readonly ChunkFile[]): string | undefined {
  const counts = new Map<string, number>();
  for (const { file } of files) {
    const name = file.split("/").at(-1) ?? file;
    const dot = name.lastIndexOf(".");
    if (dot <= 0) continue;
    const extension = name.slice(dot + 1).toLowerCase();
    if (NOT_CODE.has(extension)) continue;
    counts.set(extension, (counts.get(extension) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function choiceLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}
