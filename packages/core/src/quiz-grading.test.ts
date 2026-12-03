import type { QuizQuestion } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { choiceLetter, gradeByCode, isCodeGraded, parseResponse, scoreOf } from "./quiz-grading.js";

const choice: Extract<QuizQuestion, { kind: "multiple-choice" }> = {
  kind: "multiple-choice",
  prompt: "What does sum(2, 3) return?",
  concept: "arrow functions",
  choices: ["5", "23", "undefined"],
  correct: 0,
  explanation: "The arrow function returns a + b.",
};
const predict: Extract<QuizQuestion, { kind: "predict-output" }> = {
  kind: "predict-output",
  prompt: "What does this print?",
  concept: "reduce",
  code: "console.log(total([1, 2]))",
  answer: "[ 1, 2 ]",
  alsoAccept: ["[1, 2]"],
  explanation: "It prints the array.",
};
const bug: Extract<QuizQuestion, { kind: "spot-the-bug" }> = {
  kind: "spot-the-bug",
  prompt: "Which line has the bug?",
  concept: "operators",
  file: "src/sum.mjs",
  code: "// sum\nexport const sum = (a, b) => a - b;\n",
  bugLines: [2],
  explanation: "It subtracts instead of adding.",
};
const explain: QuizQuestion = {
  kind: "explain-line",
  prompt: "Explain line 1.",
  concept: "exports",
  file: "src/sum.mjs",
  range: { startLine: 1, endLine: 1 },
  rubric: ["exports sum"],
};

describe("parseResponse", () => {
  it("takes a choice as a letter in either case or a 1-based number, and stores the letter", () => {
    expect(parseResponse(choice, " b ")).toEqual({ ok: true, value: "B" });
    expect(parseResponse(choice, "3")).toEqual({ ok: true, value: "C" });
    expect(parseResponse(choice, "D")).toEqual({ ok: false, error: "must be one of the choices, A to C" });
    expect(parseResponse(choice, "0")).toMatchObject({ ok: false });
  });

  it("takes a line number inside the excerpt for spot the bug", () => {
    expect(parseResponse(bug, "2")).toEqual({ ok: true, value: "2" });
    expect(parseResponse(bug, "3")).toEqual({ ok: false, error: "must be a line number from 1 to 2" });
    expect(parseResponse(bug, "two")).toMatchObject({ ok: false });
  });

  it("trims free text and refuses an empty answer", () => {
    expect(parseResponse(explain, "  it exports sum \n")).toEqual({ ok: true, value: "it exports sum" });
    expect(parseResponse(explain, "   ")).toEqual({ ok: false, error: "is empty" });
  });
});

describe("gradeByCode", () => {
  it("grades a choice, naming the right one when it is wrong", () => {
    expect(gradeByCode(choice, "A")).toEqual({ verdict: "correct", feedback: choice.explanation });
    expect(gradeByCode(choice, "B")).toEqual({
      verdict: "incorrect",
      feedback: "The answer is A. The arrow function returns a + b.",
    });
  });

  it("matches predicted output ignoring extra whitespace, and accepts the listed alternatives", () => {
    expect(gradeByCode(predict, "[  1,\n2 ]").verdict).toBe("correct");
    expect(gradeByCode(predict, "[1, 2]").verdict).toBe("correct");
    expect(gradeByCode(predict, "[1,2]").verdict).toBe("incorrect");
    expect(gradeByCode(predict, "3").feedback).toBe("The answer is [ 1, 2 ]. It prints the array.");
  });

  it("grades the line named for spot the bug", () => {
    expect(gradeByCode(bug, "2").verdict).toBe("correct");
    expect(gradeByCode(bug, "1")).toEqual({
      verdict: "incorrect",
      feedback: "The bug is on line 2. It subtracts instead of adding.",
    });
  });
});

describe("scoring", () => {
  it("averages correct (1), partial (0.5) and incorrect (0)", () => {
    expect(scoreOf(["correct", "partial", "incorrect", "correct"])).toBe(0.625);
    expect(scoreOf([])).toBe(0);
  });

  it("tells code-graded questions from rubric ones", () => {
    expect([choice, predict, bug, explain].map(isCodeGraded)).toEqual([true, true, true, false]);
  });

  it("letters choices from A", () => {
    expect([0, 1, 5].map(choiceLetter)).toEqual(["A", "B", "F"]);
  });
});
