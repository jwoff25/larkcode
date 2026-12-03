import type { Hunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { reconcilerOutputSchema } from "./reconcile-prompt.js";

const hunks: Hunk[] = [
  { id: "h1", file: "src/a.ts", patch: "+a\n" },
  { id: "h2", file: "src/b.ts", patch: "+b\n" },
];
const style = (ids: string[]) => ({ hunks: ids, category: "style", summary: "s", confidence: 0.9, convention: "c" });
const schema = (extra: { answer?: "style" | "bug" } = {}) =>
  reconcilerOutputSchema({ hunks, laterChunkIds: ["003"], ...extra });
const issues = (value: unknown, extra: { answer?: "style" | "bug" } = {}) => {
  const result = schema(extra).safeParse(value);
  return result.success ? [] : result.error.issues.map((i) => i.message);
};

describe("reconcilerOutputSchema", () => {
  it("accepts items that cover every hunk once", () => {
    expect(issues({ items: [style(["h1"]), style(["h2"])] })).toEqual([]);
  });

  it("rejects a hunk left out, given twice, or unknown", () => {
    expect(issues({ items: [style(["h1"])] })).toEqual(["put hunk h2 in exactly one item (it is in 0)"]);
    expect(issues({ items: [style(["h1", "h2"]), style(["h2"])] })).toEqual([
      "put hunk h2 in exactly one item (it is in 2)",
    ]);
    expect(issues({ items: [style(["h1", "h2", "h9"])] })).toEqual(["there is no hunk h9"]);
  });

  it("only lets early work belong to a later chunk that isn't done", () => {
    const early = { hunks: ["h1", "h2"], category: "early-work", summary: "s", confidence: 1, completeness: "full" };

    expect(issues({ items: [{ ...early, chunkId: "003" }] })).toEqual([]);
    expect(issues({ items: [{ ...early, chunkId: "001" }] })).toEqual([
      "early work must belong to a later chunk that isn't done yet: 003",
    ]);
  });

  it("only lets a bug fix rewrite files its hunks touch, and never private paths", () => {
    const bug = (path: string) => ({
      hunks: ["h1", "h2"].slice(0, 1),
      category: "bug",
      summary: "s",
      confidence: 1,
      problem: "p",
      fix: { files: [{ path, content: "x" }] },
    });

    expect(issues({ items: [bug("src/a.ts"), style(["h2"])] })).toEqual([]);
    expect(issues({ items: [bug("src/b.ts"), style(["h2"])] })).toEqual([
      "a fix may only change the files its hunks touch: src/a.ts",
    ]);
    expect(issues({ items: [bug(".harness/plan.json"), style(["h2"])] })).toContain(
      "must not be inside .harness/ or a .git folder, or a .env file",
    );
  });

  it("requires one item of the user's answer when they said what the edit is", () => {
    expect(issues({ items: [style(["h1", "h2"])] }, { answer: "style" })).toEqual([]);
    expect(issues({ items: [style(["h1", "h2"])] }, { answer: "bug" })).toEqual([
      "the user says this is bug: return one bug item",
    ]);
  });
});
