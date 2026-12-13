import { describe, expect, it } from "vitest";
import {
  isLegacyQuiz,
  LogEventSchema,
  type QuizQuestion,
  QuizQuestionSchema,
  type QuizRound,
  QuizSchema,
} from "./index.js";

const multipleChoice: QuizQuestion = {
  kind: "multiple-choice",
  prompt: "What does sum(2, 3) return?",
  concept: "arrow functions",
  code: null,
  choices: [
    { text: "5", why: "It returns a + b." },
    { text: "23", why: "Both are numbers, so + adds." },
    { text: "undefined", why: "An expression body is returned." },
  ],
  correct: 0,
  explanation: "The arrow function returns a + b.",
};

const graded = (passed: boolean): QuizRound => ({
  reexplanation: null,
  questions: [multipleChoice],
  result: {
    answers: [{ response: "A", verdict: passed ? "correct" : "incorrect", feedback: "See the explanation." }],
    score: passed ? 1 : 0,
    passThreshold: 0.8,
    passed,
  },
});

const quiz = (rounds: QuizRound[]) => ({ chunkId: "003", appliedSha: "a".repeat(40), rounds });

describe("quiz questions", () => {
  it("accepts a multiple-choice question, with or without a snippet", () => {
    expect(QuizQuestionSchema.parse(multipleChoice)).toEqual(multipleChoice);
    const withCode = { ...multipleChoice, code: "console.log(sum(2, 3));" };
    expect(QuizQuestionSchema.parse(withCode)).toEqual(withCode);
  });

  it("rejects one choice, a choice without its reason, or another kind of question", () => {
    expect(QuizQuestionSchema.safeParse({ ...multipleChoice, choices: [multipleChoice.choices[0]] }).success).toBe(
      false,
    );
    expect(QuizQuestionSchema.safeParse({ ...multipleChoice, choices: ["5", "23"] }).success).toBe(false);
    expect(
      QuizQuestionSchema.safeParse({ kind: "what-would-break", prompt: "Why?", concept: "x", rubric: ["y"] }).success,
    ).toBe(false);
  });
});

describe("isLegacyQuiz", () => {
  it("spots quizzes with free-text questions or plain-string choices", () => {
    const open = (question: unknown) => ({ ...quiz([]), rounds: [{ questions: [question] }] });
    expect(isLegacyQuiz(open({ kind: "explain-line", prompt: "Explain." }))).toBe(true);
    expect(isLegacyQuiz(open({ kind: "multiple-choice", code: null, choices: ["5", "23"] }))).toBe(true);
    const { code: _code, ...withoutCode } = multipleChoice;
    expect(isLegacyQuiz(open(withoutCode))).toBe(true);
    expect(isLegacyQuiz(quiz([graded(true)]))).toBe(false);
    expect(isLegacyQuiz("not a quiz")).toBe(false);
  });
});

describe("quiz.json", () => {
  it("accepts failed rounds followed by an open one", () => {
    const open: QuizRound = {
      reexplanation: "Arrow functions return their body.",
      questions: [multipleChoice],
      result: null,
    };
    const value = quiz([graded(false), open]);
    expect(QuizSchema.parse(value)).toEqual(value);
  });

  it("rejects a passed or ungraded round before the last", () => {
    expect(QuizSchema.safeParse(quiz([graded(true), graded(false)])).success).toBe(false);
    const open: QuizRound = { reexplanation: null, questions: [multipleChoice], result: null };
    expect(QuizSchema.safeParse(quiz([open, graded(true)])).success).toBe(false);
  });

  it("rejects a graded round with a missing answer", () => {
    const round = graded(true);
    const broken = { ...round, questions: [multipleChoice, multipleChoice] };
    expect(QuizSchema.safeParse(quiz([broken])).success).toBe(false);
  });

  it("rejects a quiz with no rounds", () => {
    expect(QuizSchema.safeParse(quiz([])).success).toBe(false);
  });
});

describe("quiz log events", () => {
  const ts = "2026-01-02T03:04:05.000Z";

  it("records a graded round with its score, and a skip without one", () => {
    const passed = { ts, type: "quiz", chunkId: "002", outcome: "passed", round: 1, score: 0.9 };
    const skipped = { ts, type: "quiz", chunkId: "002", outcome: "skipped" };
    expect(LogEventSchema.parse(passed)).toEqual(passed);
    expect(LogEventSchema.parse(skipped)).toEqual(skipped);
  });

  it("rejects a graded round without a score", () => {
    expect(LogEventSchema.safeParse({ ts, type: "quiz", chunkId: "002", outcome: "failed", round: 1 }).success).toBe(
      false,
    );
  });
});
