import type { Annotation } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { annotationsAtLine, annotationsForFile, describeRange, unitTestNotes } from "./annotations.js";

const note = (file: string, startLine: number, endLine: number, text = "note"): Annotation => ({
  file,
  range: { startLine, endLine },
  kind: "block",
  text,
});

describe("annotations", () => {
  const all = [
    note("a.ts", 1, 10, "block"),
    note("b.ts", 1, 1),
    note("a.ts", 4, 4, "line"),
    note("a.ts", 3, 6, "middle"),
  ];

  it("keeps a file's annotations with their index in the chunk's list", () => {
    expect(annotationsForFile(all, "a.ts").map((a) => a.index)).toEqual([0, 2, 3]);
    expect(annotationsForFile(all, "c.ts")).toEqual([]);
  });

  it("lists the annotations covering a line, narrowest first", () => {
    const onA = annotationsForFile(all, "a.ts");

    expect(annotationsAtLine(onA, 4).map((a) => a.annotation.text)).toEqual(["line", "middle", "block"]);
    expect(annotationsAtLine(onA, 10).map((a) => a.annotation.text)).toEqual(["block"]);
    expect(annotationsAtLine(onA, 11)).toEqual([]);
  });

  it("describes one line or a range", () => {
    expect(describeRange({ startLine: 4, endLine: 4 })).toBe("line 4");
    expect(describeRange({ startLine: 4, endLine: 9 })).toBe("lines 4–9");
  });
});

describe("unitTestNotes", () => {
  const test = {
    file: "src/a.test.ts",
    range: { startLine: 4, endLine: 9 },
    name: "parses a round",
    covers: { file: "src/a.ts", name: "parseRound", range: { startLine: 2, endLine: 6 } },
  };

  it("notes the test and the code it checks, each linking to the other", () => {
    expect(unitTestNotes([test])).toEqual([
      {
        note: {
          file: "src/a.test.ts",
          range: test.range,
          kind: "test",
          text: "**parses a round** checks `parseRound` in `src/a.ts`, lines 2–6.",
        },
        link: { file: "src/a.ts", line: 2, label: "Go to parseRound" },
      },
      {
        note: { file: "src/a.ts", range: test.covers.range, kind: "tested", text: "Checked by **parses a round**." },
        link: { file: "src/a.test.ts", line: 4, label: "Go to the test" },
      },
    ]);
  });

  it("only notes the test when the tested code is outside the chunk", () => {
    const outside = { ...test, covers: { file: "src/b.ts", name: "b", range: null } };
    expect(unitTestNotes([outside])).toEqual([
      {
        note: expect.objectContaining({ kind: "test", text: "**parses a round** checks `b` in `src/b.ts`." }),
        link: undefined,
      },
    ]);
  });
});
