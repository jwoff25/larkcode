import { describe, expect, it } from "vitest";
import { LogEventSchema, type QuizQuestion, QuizQuestionSchema, type QuizRound, QuizSchema } from "./index.js";

const multipleChoice: QuizQuestion = {
  kind: "multiple-choice",
  prompt: "What does sum(2, 3) return?",
  concept: "arrow functions",
  choices: ["5", "23", "undefined"],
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
  it("accepts every kind", () => {
    const questions: QuizQuestion[] = [
      multipleChoice,
      {
        kind: "predict-output",
        prompt: "What does this print?",
        concept: "reduce",
        code: "console.log([1, 2].reduce((a, b) => a + b, 0));",
        answer: "3",
        alsoAccept: [],
        explanation: "1 + 2.",
      },
      {
        kind: "spot-the-bug",
        prompt: "Which line has the bug?",
        concept: "off-by-one",
        file: "src/sum.mjs",
        code: "export const sum = (a, b) => a - b;\n",
        bugLines: [1],
        explanation: "It subtracts.",
      },
      {
        kind: "explain-line",
        prompt: "Explain line 2.",
        concept: "reduce",
        file: "src/main.mjs",
        range: { startLine: 2, endLine: 2 },
        rubric: ["sums the list"],
      },
      {
        kind: "what-would-break",
        prompt: "What breaks if sum is renamed?",
        concept: "imports",
        rubric: ["main.mjs imports it by name"],
      },
    ];
    for (const question of questions) expect(QuizQuestionSchema.parse(question)).toEqual(question);
  });

  it("rejects a multiple-choice question with one choice, or a rubric-graded question without a rubric", () => {
    expect(QuizQuestionSchema.safeParse({ ...multipleChoice, choices: ["5"] }).success).toBe(false);
    expect(
      QuizQuestionSchema.safeParse({ kind: "what-would-break", prompt: "Why?", concept: "x", rubric: [] }).success,
    ).toBe(false);
  });

  it("rejects a spot-the-bug question outside the project", () => {
    const question = { ...multipleChoice, kind: "spot-the-bug", file: "../x.js", code: "x", bugLines: [1] };
    expect(QuizQuestionSchema.safeParse(question).success).toBe(false);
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
