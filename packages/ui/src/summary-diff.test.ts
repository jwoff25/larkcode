import { describe, expect, it } from "vitest";
import { summaryParts } from "./summary-diff.js";

const changed = (before: string, after: string) =>
  summaryParts(before, after)
    .filter((p) => p.isChanged)
    .map((p) => p.text.trim());

describe("summaryParts", () => {
  it.each([
    ["nothing when only punctuation differs", "Keeps rooms. Counts them.", "Keeps rooms, counts them.", []],
    ["an added sentence", "Keeps every room.", "Keeps every room. It also saves them.", ["It also saves them."]],
    ["a changed word", "Keeps up to ten open rooms at once.", "Keeps up to fifty open rooms at once.", ["fifty"]],
    ["one run across a short unchanged gap", "a b c d e", "x b y d e", ["x b y"]],
    ["nothing when text was only removed", "Keeps rooms. Counts them.", "Keeps rooms.", []],
    ["everything when nothing is shared", "Old words here.", "Entirely different text", ["Entirely different text"]],
  ])("marks %s", (_name, before, after, expected) => {
    expect(changed(before, after)).toEqual(expected);
  });

  it("gives back the whole summary, with single spaces", () => {
    const parts = summaryParts("Keeps rooms for a while.", "Keeps  big rooms for a\nlong while. Then stops.");
    expect(parts.map((p) => p.text).join("")).toBe("Keeps big rooms for a long while. Then stops.");
    expect(summaryParts("Something.", "")).toEqual([]);
  });
});
