import { MAX_CODE_SELECTION_CHARS } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import type { CodeRow } from "./annotated-code.js";
import { selectionFromRows } from "./code-selection.js";

const diff: CodeRow[] = [
  { key: "d0", kind: "hunk", text: "@@ -1,3 +1,3 @@" },
  { key: "d1", kind: "context", text: "a", oldLine: 1, newLine: 1 },
  { key: "d2", kind: "removed", text: "b", oldLine: 2 },
  { key: "d3", kind: "removed", text: "c", oldLine: 3 },
  { key: "d4", kind: "added", text: "B", newLine: 2 },
];

describe("selectionFromRows", () => {
  it("takes the lines of a file either way round", () => {
    const rows: CodeRow[] = ["x", "y", "z"].map((text, i) => ({ key: `f${i}`, kind: "line", text, newLine: i + 1 }));
    expect(selectionFromRows("a.ts", rows, { anchor: 2, focus: 1 })).toEqual({
      ok: true,
      selection: { file: "a.ts", range: { startLine: 2, endLine: 3 }, view: "file", text: "y\nz" },
    });
  });

  it("keeps diff markers, leaves out hunk headers and numbers lines in the file as it is now", () => {
    expect(selectionFromRows("a.ts", diff, { anchor: 0, focus: 4 })).toEqual({
      ok: true,
      selection: { file: "a.ts", range: { startLine: 1, endLine: 2 }, view: "diff", text: " a\n-b\n-c\n+B" },
    });
  });

  it("numbers removed lines alone as the file was", () => {
    expect(selectionFromRows("a.ts", diff, { anchor: 2, focus: 3 })).toMatchObject({
      ok: true,
      selection: { range: { startLine: 2, endLine: 3 }, text: "-b\n-c" },
    });
  });

  it("offers nothing for a hunk header, and refuses empty lines or too much code", () => {
    expect(selectionFromRows("a.ts", diff, { anchor: 0, focus: 0 })).toBeUndefined();
    const blank: CodeRow[] = [{ key: "f0", kind: "line", text: "  ", newLine: 1 }];
    expect(selectionFromRows("a.ts", blank, { anchor: 0, focus: 0 })).toMatchObject({ ok: false });
    const long: CodeRow[] = [{ key: "f0", kind: "line", text: "x".repeat(MAX_CODE_SELECTION_CHARS + 1), newLine: 1 }];
    expect(selectionFromRows("a.ts", long, { anchor: 0, focus: 0 })).toEqual({
      ok: false,
      error: "That's 20,001 characters of code. Select at most 20,000 to ask about.",
    });
  });
});
