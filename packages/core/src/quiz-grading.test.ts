import type { QuizQuestion } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { choiceLetter, gradeAnswer, parseResponse, scoreOf, shuffleChoices } from "./quiz-grading.js";

const question: QuizQuestion = {
  kind: "multiple-choice",
  prompt: "What does sum(2, 3) return?",
  concept: "arrow functions",
  code: null,
  choices: [
    { text: "5", why: "The body a + b is returned." },
    { text: "23", why: "That would be string concatenation, but both are numbers." },
    { text: "undefined", why: "An arrow function with an expression body returns it." },
  ],
  correct: 0,
  explanation: "The arrow function returns a + b.",
};

describe("parseResponse", () => {
  it("takes a choice as a letter in either case or a 1-based number, and returns the letter", () => {
    expect(parseResponse(question, " b ")).toEqual({ ok: true, value: "B" });
    expect(parseResponse(question, "3")).toEqual({ ok: true, value: "C" });
    expect(parseResponse(question, "D")).toEqual({ ok: false, error: "must be one of the choices, A to C" });
    expect(parseResponse(question, "0")).toMatchObject({ ok: false });
    expect(parseResponse(question, "five")).toMatchObject({ ok: false });
    expect(parseResponse(question, "   ")).toEqual({ ok: false, error: "is empty" });
  });
});

describe("gradeAnswer", () => {
  it("grades the right choice correct with the explanation", () => {
    expect(gradeAnswer(question, "A")).toEqual({ verdict: "correct", feedback: question.explanation });
  });

  it("says why a wrong choice is wrong, then which is right and why", () => {
    expect(gradeAnswer(question, "B")).toEqual({
      verdict: "incorrect",
      feedback:
        "That would be string concatenation, but both are numbers. The answer is A. The arrow function returns a + b.",
    });
  });
});

describe("shuffleChoices", () => {
  it("reorders the choices and moves the right answer's index with them", () => {
    // With random always 0, each swap takes the first element: [0,1,2] -> [1,2,0].
    const shuffled = shuffleChoices(question, () => 0);
    expect(shuffled.choices.map((c) => c.text)).toEqual(["23", "undefined", "5"]);
    expect(shuffled.correct).toBe(2);
    expect(gradeAnswer(shuffled, "C").verdict).toBe("correct");
  });

  it("keeps every choice exactly once", () => {
    const shuffled = shuffleChoices(question, Math.random);
    expect(shuffled.choices.map((c) => c.text).sort()).toEqual(["23", "5", "undefined"]);
    expect(shuffled.choices[shuffled.correct]?.text).toBe("5");
  });
});

describe("scoring", () => {
  it("averages correct (1) and incorrect (0)", () => {
    expect(scoreOf(["correct", "incorrect", "correct", "correct"])).toBe(0.75);
    expect(scoreOf([])).toBe(0);
  });

  it("letters choices from A", () => {
    expect([0, 1, 5].map(choiceLetter)).toEqual(["A", "B", "F"]);
  });
});
