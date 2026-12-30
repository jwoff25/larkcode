import { describe, expect, it } from "vitest";
import { explainPrompt } from "./explain.js";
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

describe("the explainer's prompt for a fixed chunk", () => {
  it("shows every note of the earlier explanation with the path a correction gives", () => {
    const files = [{ path: "a.ts", content: "one();\ntwo();\n", patch: "" }];
    const note = (line: number, text: string) => ({
      file: "a.ts",
      range: { startLine: line, endLine: line },
      kind: "line" as const,
      text,
    });
    const explanation = {
      summary: "Calls both.",
      annotations: [note(1, "Calls one."), note(2, "Calls two.")],
      whyNotes: [],
      unitTests: [],
      filePurposes: [],
      folderPurposes: [],
      fileSummaries: [],
      next: null,
    };
    const messages = explainPrompt(files, false).render({
      spec: "A spec.",
      depth: "brief",
      chunk: {
        id: "001",
        title: "Both",
        intent: "Call both.",
        files: ["a.ts"],
        estLines: 2,
        dependsOn: [],
        attempts: [],
        verify: "",
        status: "presented",
        boilerplate: false,
      },
      position: { index: 1, total: 1 },
      files,
      nextChunk: undefined,
      correcting: { explanation, changes: "+two();", summariesBefore: new Map() },
    });
    const text = JSON.stringify(messages.map(({ content }) => content));
    expect(text).toContain(JSON.stringify(`/annotations/1: ${JSON.stringify(note(2, "Calls two."))}`).slice(1, -1));
    expect(text).toContain("/whyNotes: []");
  });
});
