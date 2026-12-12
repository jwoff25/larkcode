import { describe, expect, it } from "vitest";
import { overBudgetTag } from "./command-utils.js";

describe("overBudgetTag", () => {
  it("tags a chunk kept over its line budget, and nothing else", () => {
    expect(overBudgetTag({ overBudget: 70 })).toBe(" [over its 70-line budget]");
    expect(overBudgetTag({})).toBe("");
  });
});
