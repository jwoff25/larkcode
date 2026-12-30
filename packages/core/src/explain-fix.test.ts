import { describe, expect, it } from "vitest";
import { movedRange } from "./explain-fix.js";

const before = ["import a", "", "function one() {", "  return 1;", "}", "", "function two() {", "  return 2;", "}"];

describe("movedRange", () => {
  it("follows lines that moved", () => {
    const after = ["import a", "import b", ...before.slice(1)];
    expect(movedRange(before, after, { startLine: 7, endLine: 9 })).toEqual({ startLine: 8, endLine: 10 });
  });

  it("keeps a function whose inside changed, by its first and last line", () => {
    const after = [...before.slice(0, 3), "  const x = 1;", "  return x;", ...before.slice(4)];
    expect(movedRange(before, after, { startLine: 3, endLine: 5 })).toEqual({ startLine: 3, endLine: 6 });
  });

  it("takes the nearest of equal lines", () => {
    const twice = [...before, ...before];
    expect(movedRange(twice, ["// new", ...twice], { startLine: 12, endLine: 14 })).toEqual({
      startLine: 13,
      endLine: 15,
    });
  });

  it("gives up on code that is gone, and on a changed line that is no landmark", () => {
    expect(movedRange(before, ["import a"], { startLine: 3, endLine: 5 })).toBeUndefined();
    expect(movedRange(["}", "x", "}"], ["}", "y", "}"], { startLine: 1, endLine: 2 })).toBeUndefined();
    expect(movedRange(before, before, { startLine: 40, endLine: 41 })).toBeUndefined();
  });
});
