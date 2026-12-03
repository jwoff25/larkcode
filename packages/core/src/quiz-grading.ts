import { assertNever, type QuizQuestion, type Verdict } from "@larkcode/schema";
import { countLines } from "./explain.js";

/** What each verdict adds to a round's score. */
export const VERDICT_SCORES: Readonly<Record<Verdict, number>> = { correct: 1, partial: 0.5, incorrect: 0 };

/** Question kinds graded by code; the rest are graded by the model against their rubric. */
export type CodeGradedQuestion = Extract<QuizQuestion, { kind: "multiple-choice" | "predict-output" | "spot-the-bug" }>;
export type RubricQuestion = Extract<QuizQuestion, { kind: "explain-line" | "what-would-break" }>;

/** True for questions graded by code. */
export function isCodeGraded(question: QuizQuestion): question is CodeGradedQuestion {
  return question.kind === "multiple-choice" || question.kind === "predict-output" || question.kind === "spot-the-bug";
}

/** The letter a multiple-choice answer is shown and stored as: 0 is "A". */
export function choiceLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

/**
 * The user's answer to `question`, in the form it is stored: a choice letter for multiple choice, a line number for
 * spot the bug, the trimmed text otherwise. An error message when the answer doesn't fit the question.
 */
export function parseResponse(
  question: QuizQuestion,
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const text = raw.trim();
  if (text === "") return { ok: false, error: "is empty" };
  switch (question.kind) {
    case "multiple-choice": {
      const index = choiceIndex(text, question.choices.length);
      const last = choiceLetter(question.choices.length - 1);
      return index === undefined
        ? { ok: false, error: `must be one of the choices, A to ${last}` }
        : { ok: true, value: choiceLetter(index) };
    }
    case "spot-the-bug": {
      const lines = countLines(question.code);
      const line = Number(text);
      return /^\d+$/.test(text) && line >= 1 && line <= lines
        ? { ok: true, value: String(line) }
        : { ok: false, error: `must be a line number from 1 to ${lines}` };
    }
    case "predict-output":
    case "explain-line":
    case "what-would-break":
      return { ok: true, value: text };
    default:
      return assertNever(question);
  }
}

/** A letter (A, b) or a 1-based number naming one of `count` choices. */
function choiceIndex(text: string, count: number): number | undefined {
  const index = /^[A-Za-z]$/.test(text)
    ? text.toUpperCase().charCodeAt(0) - 65
    : /^\d+$/.test(text)
      ? Number(text) - 1
      : -1;
  return index >= 0 && index < count ? index : undefined;
}

/** Grades an answer (as `parseResponse` stored it) to a question graded by code. */
export function gradeByCode(question: CodeGradedQuestion, response: string): { verdict: Verdict; feedback: string } {
  switch (question.kind) {
    case "multiple-choice": {
      const right = choiceLetter(question.correct);
      return response === right
        ? { verdict: "correct", feedback: question.explanation }
        : { verdict: "incorrect", feedback: `The answer is ${right}. ${question.explanation}` };
    }
    case "predict-output": {
      const accepted = [question.answer, ...question.alsoAccept].map(normaliseOutput);
      return accepted.includes(normaliseOutput(response))
        ? { verdict: "correct", feedback: question.explanation }
        : { verdict: "incorrect", feedback: `The answer is ${question.answer}. ${question.explanation}` };
    }
    case "spot-the-bug": {
      const lines = question.bugLines.join(", ");
      return question.bugLines.includes(Number(response))
        ? { verdict: "correct", feedback: question.explanation }
        : {
            verdict: "incorrect",
            feedback: `The bug is on line${question.bugLines.length === 1 ? "" : "s"} ${lines}. ${question.explanation}`,
          };
    }
    default:
      return assertNever(question);
  }
}

/** Output compared without leading, trailing or repeated whitespace: `1  2\n` matches `1 2`. */
function normaliseOutput(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** The mean worth of the verdicts, from 0 to 1. */
export function scoreOf(verdicts: readonly Verdict[]): number {
  if (verdicts.length === 0) return 0;
  return verdicts.reduce((total, verdict) => total + VERDICT_SCORES[verdict], 0) / verdicts.length;
}
