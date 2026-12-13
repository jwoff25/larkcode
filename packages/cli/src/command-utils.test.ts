import { describe, expect, it } from "vitest";
import { formatSpecQuestion } from "./command-utils.js";

describe("formatSpecQuestion", () => {
  it("numbers the suggested answers, and asks plainly when there are none", () => {
    expect(formatSpecQuestion("Integers only?", ["Yes"])).toBe(
      "Integers only?\n  1. Yes\n(Type 1 to pick, or type your own answer. Press Enter to let the planner decide.)",
    );
    expect(formatSpecQuestion("Name?", [])).toBe(
      "Name?\n(Type your answer, or press Enter to let the planner decide.)",
    );
  });
});
