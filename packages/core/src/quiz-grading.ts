import { t } from "@larkcode/i18n";
import type { QuizQuestion, Verdict } from "@larkcode/schema";

/** What each verdict adds to a round's score. */
export const VERDICT_SCORES: Readonly<Record<Verdict, number>> = { correct: 1, incorrect: 0 };

/** The letter a choice is shown and stored as: 0 is "A". */
export function choiceLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

/**
 * The user's answer to `question` as the letter of the choice it names, or an error message when it names none.
 * Takes a letter (A, b) or a 1-based number.
 */
export function parseResponse(
  question: QuizQuestion,
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const text = raw.trim();
  if (text === "") return { ok: false, error: t`is empty` };
  const index = choiceIndex(text, question.choices.length);
  const last = choiceLetter(question.choices.length - 1);
  return index === undefined
    ? { ok: false, error: t`must be one of the choices, A to ${last}` }
    : { ok: true, value: choiceLetter(index) };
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

/**
 * Grades an answer (a choice letter, as `parseResponse` returns it) against the answer written with the question.
 * A wrong answer's feedback says why the picked choice is wrong, then which is right and why.
 */
export function gradeAnswer(question: QuizQuestion, response: string): { verdict: Verdict; feedback: string } {
  const right = choiceLetter(question.correct);
  if (response === right) return { verdict: "correct", feedback: question.explanation };
  const picked = question.choices[response.charCodeAt(0) - 65];
  const why = picked ? `${picked.why} ` : "";
  return { verdict: "incorrect", feedback: `${why}The answer is ${right}. ${question.explanation}` };
}

/** The mean worth of the verdicts, from 0 to 1. */
export function scoreOf(verdicts: readonly Verdict[]): number {
  if (verdicts.length === 0) return 0;
  return verdicts.reduce((total, verdict) => total + VERDICT_SCORES[verdict], 0) / verdicts.length;
}

/**
 * The question with its choices in a random order (the right one's index follows it), so the right answer isn't
 * wherever the model tends to put it. `random` returns numbers in [0, 1), like `Math.random`.
 */
export function shuffleChoices(question: QuizQuestion, random: () => number): QuizQuestion {
  const order = question.choices.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j] as number, order[i] as number];
  }
  return {
    ...question,
    choices: order.map((i) => question.choices[i] as QuizQuestion["choices"][number]),
    correct: order.indexOf(question.correct),
  };
}
