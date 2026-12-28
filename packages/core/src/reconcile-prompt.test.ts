import type { Hunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import {
  MAX_EDITED_FILES_TOTAL_CHARS,
  MAX_HUNKS_TOTAL_CHARS,
  type ReconcilePromptInput,
  type ReconcilerSchemaOptions,
  reconcilePrompt,
  reconcilerOutputSchema,
} from "./reconcile-prompt.js";

const hunks: Hunk[] = [
  { id: "h1", file: "src/a.ts", patch: "+a\n" },
  { id: "h2", file: "src/b.ts", patch: "+b\n" },
];
const style = (ids: string[]) => ({ hunks: ids, category: "style", summary: "s", confidence: 0.9, convention: "c" });
const editedFiles = [
  { path: "src/a.ts", content: "export const a = 1;\nexport const kept = 2;\n" },
  { path: "src/b.ts", content: "b\n" },
];
type Extra = Partial<Omit<ReconcilerSchemaOptions, "hunks" | "laterChunkIds">>;
const schema = (extra: Extra = {}) => reconcilerOutputSchema({ hunks, laterChunkIds: ["003"], editedFiles, ...extra });
const issues = (value: unknown, extra: Extra = {}) => {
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
      "must not be inside a .harness or .git folder",
    );
  });

  it("requires one item of the user's answer when they said what the edit is", () => {
    expect(issues({ items: [style(["h1", "h2"])] }, { answer: "style" })).toEqual([]);
    expect(issues({ items: [style(["h1", "h2"])] }, { answer: "bug" })).toEqual([
      "the user says this is bug: return one bug item",
    ]);
  });

  it("requires one item, of any kind, when the user answered in their own words", () => {
    const ownAnswer = { question: "What is it?", text: "A refactor." };
    const bug = { hunks: ["h1", "h2"], category: "bug", summary: "s", confidence: 0.9, problem: "p", fix: null };
    expect(issues({ items: [bug] }, { ownAnswer })).toEqual([]);
    expect(issues({ items: [style(["h1"]), style(["h2"])] }, { ownAnswer })).toEqual([
      "the user answered about these edits as one: return one item covering every hunk",
    ]);
  });
});

describe("a bug's fix", () => {
  const bug = (files: object[]) => ({
    items: [
      { hunks: ["h1"], category: "bug", summary: "s", confidence: 0.9, problem: "p", fix: { files } },
      style(["h2"]),
    ],
  });

  it("comes as small edits, applied to the user's file", () => {
    const value = schema().parse(bug([{ path: "src/a.ts", edits: [{ find: "a = 1", replace: "a = 2" }] }]));
    expect(value.items[0]).toMatchObject({
      fix: { files: [{ path: "src/a.ts", content: "export const a = 2;\nexport const kept = 2;\n" }] },
    });
  });

  it("is sent back when an edit doesn't fit the file", () => {
    expect(issues(bug([{ path: "src/a.ts", edits: [{ find: "a = 9", replace: "a = 2" }] }]))).toEqual([
      `edit 1's find text isn't in the file: "a = 9"`,
    ]);
  });
});

describe("reconcilePrompt", () => {
  const input = (overrides: Partial<ReconcilePromptInput>): ReconcilePromptInput => ({
    spec: "spec",
    conventions: "conventions",
    chunk: {
      id: "002",
      title: "t",
      intent: "i",
      files: ["src/a.ts"],
      estLines: 10,
      dependsOn: [],
      verify: "v",
      status: "presented",
      attempts: [],
      boilerplate: false,
    },
    presented: [],
    laterChunks: [],
    hunks: [],
    editedFiles: [],
    ...overrides,
  });
  const render = (value: ReconcilePromptInput) =>
    reconcilePrompt({ hunks: value.hunks, editedFiles: value.editedFiles, laterChunkIds: [] })
      .render(value)
      .map((m) => m.content)
      .join("\n");

  it("names hunks past the total limit by their line counts instead of showing them", () => {
    const line = `+${"x".repeat(99)}\n`;
    const big = (id: string, file: string): Hunk => ({ id, file, patch: line.repeat(39) });
    const count = Math.ceil(MAX_HUNKS_TOTAL_CHARS / (line.length * 39)) + 2;
    const many = Array.from({ length: count }, (_, i) => big(`h${i + 1}`, `src/f${i}.ts`));

    const text = render(input({ hunks: many }));

    expect(text).toContain("[h1]\n+xxx");
    expect(text).toContain(`[h${count}]\n[a hunk in src/f${count - 1}.ts: 39 lines added, 0 removed; not shown`);
    expect(text.length).toBeLessThan(MAX_HUNKS_TOTAL_CHARS + 20_000);
  });

  it("names edited files past the total limit instead of quoting them", () => {
    const content = "y".repeat(MAX_EDITED_FILES_TOTAL_CHARS - 10);

    const text = render(
      input({
        editedFiles: [
          { path: "src/a.ts", content },
          { path: "src/b.ts", content: "z".repeat(20) },
          { path: "src/c.ts", content: undefined },
        ],
      }),
    );

    expect(text).toContain(content);
    expect(text).toContain("src/b.ts is too long to show in full with the other edited files");
    expect(text).toContain("The user deleted src/c.ts.");
  });
});
