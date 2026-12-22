import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { countLines, type ExplainedFile, explainPrompt, explanationSchema } from "./explain.js";

const files: ExplainedFile[] = [
  { path: "src/a.ts", content: "one\ntwo\nthree\n", patch: "+one\n+two\n+three\n" },
  { path: "src/a.test.ts", content: "test one\ntest two\n", patch: "+test one\n+test two\n" },
  { path: "old.ts", content: undefined, patch: "-gone\n" },
];

const explanation = (extra: Record<string, unknown> = {}) => ({
  summary: "Adds a.",
  annotations: [{ file: "src/a.ts", range: { startLine: 1, endLine: 3 }, kind: "block", text: "All of it." }],
  whyNotes: [],
  unitTests: [],
  next: { summary: "Then b.", connectsVia: "a()" },
  ...extra,
});

const chunk: PlanChunk = {
  id: "002",
  title: "Add a",
  intent: "The a module.",
  files: ["src/a.ts", "old.ts"],
  estLines: 4,
  dependsOn: [],
  verify: "npm test",
  status: "pending",
  attempts: [],
  boilerplate: false,
};

describe("explanationSchema", () => {
  it("accepts annotations inside the changed files", () => {
    expect(explanationSchema(files, true).safeParse(explanation()).success).toBe(true);
  });

  it.each([
    [
      "a file the chunk didn't change",
      { file: "src/b.ts", range: { startLine: 1, endLine: 1 } },
      /annotate only files/,
    ],
    ["a deleted file", { file: "old.ts", range: { startLine: 1, endLine: 1 } }, /annotate only files/],
    ["lines past the end", { file: "src/a.ts", range: { startLine: 2, endLine: 4 } }, /has lines 1 to 3/],
  ])("rejects an annotation on %s", (_name, where, message) => {
    const annotations = [{ kind: "line", text: "Note.", ...where }];
    const result = explanationSchema(files, true).safeParse(explanation({ annotations }));
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message).join("\n")).toMatch(message);
  });

  it("requires next exactly when another chunk follows", () => {
    expect(explanationSchema(files, true).safeParse(explanation({ next: null })).success).toBe(false);
    expect(explanationSchema(files, false).safeParse(explanation()).success).toBe(false);
    expect(explanationSchema(files, false).safeParse(explanation({ next: null })).success).toBe(true);
  });

  it("accepts unit tests that point at code in the chunk, or by name at code outside it", () => {
    const unitTests = [
      {
        file: "src/a.test.ts",
        range: { startLine: 1, endLine: 1 },
        name: "parses one",
        covers: { file: "src/a.ts", name: "one", range: { startLine: 1, endLine: 2 } },
      },
      {
        file: "src/a.test.ts",
        range: { startLine: 2, endLine: 2 },
        name: "uses b",
        covers: { file: "src/b.ts", name: "b", range: null },
      },
    ];
    expect(explanationSchema(files, true).safeParse(explanation({ unitTests })).success).toBe(true);
  });

  it.each([
    ["a test in a file the chunk didn't change", { file: "src/c.test.ts" }, {}, /list only tests in files/],
    ["a test past the end of its file", { range: { startLine: 1, endLine: 3 } }, {}, /has lines 1 to 2/],
    ["tested code in the chunk without lines", {}, { range: null }, /give the tested code's lines/],
    ["lines for tested code outside the chunk", {}, { file: "src/b.ts" }, /its range must be null/],
    ["tested code past the end of its file", {}, { range: { startLine: 2, endLine: 9 } }, /has lines 1 to 3/],
  ])("rejects %s", (_name, test, covers, message) => {
    const unitTests = [
      {
        file: "src/a.test.ts",
        range: { startLine: 1, endLine: 2 },
        name: "parses",
        ...test,
        covers: { file: "src/a.ts", name: "one", range: { startLine: 1, endLine: 1 }, ...covers },
      },
    ];
    const result = explanationSchema(files, true).safeParse(explanation({ unitTests }));
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message).join("\n")).toMatch(message);
  });

  it("accepts file and folder purposes for what the chunk touches, and defaults them to none", () => {
    const filePurposes = [{ file: "src/a.ts", purpose: "Adds numbers." }];
    const folderPurposes = [
      { folder: "src", purpose: "The program's code." },
      { folder: ".", purpose: "Project files." },
    ];
    const withTop = [...files, { path: "package.json", content: "{}\n", patch: "+{}\n" }];
    const parsed = explanationSchema(withTop, true).safeParse(explanation({ filePurposes, folderPurposes }));
    expect(parsed.success).toBe(true);
    expect(parsed.data?.folderPurposes).toEqual(folderPurposes);
    const bare = explanationSchema(files, true).safeParse(explanation());
    expect(bare.data).toMatchObject({ filePurposes: [], folderPurposes: [] });
  });

  it.each([
    ["a file the chunk didn't change", { filePurposes: [{ file: "src/b.ts", purpose: "B." }] }, /describe only files/],
    ["a deleted file", { filePurposes: [{ file: "old.ts", purpose: "Old." }] }, /describe only files/],
    [
      "a folder the chunk didn't touch",
      { folderPurposes: [{ folder: "lib", purpose: "L." }] },
      /only these folders: src$/,
    ],
  ])("rejects a purpose for %s", (_name, extra, message) => {
    const result = explanationSchema(files, true).safeParse(explanation(extra));
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message).join("\n")).toMatch(message);
  });

  it("requires at least one annotation", () => {
    expect(explanationSchema(files, true).safeParse(explanation({ annotations: [] })).success).toBe(false);
  });
});

describe("explainPrompt", () => {
  it("numbers each file's lines, says what was deleted, and asks for brief notes in brief depth", () => {
    const [message] = explainPrompt(files, false).render({
      spec: "# Spec",
      depth: "brief",
      chunk,
      position: { index: 2, total: 2 },
      files,
      nextChunk: undefined,
      summariesBefore: new Map([["src/a.ts", "Holds three words."]]),
    });

    expect(message?.content).toContain("Depth: brief.");
    expect(message?.content).toContain("Chunk 2 of 2 (002): Add a");
    expect(message?.content).toContain("src/a.ts after the chunk:\n1 | one\n2 | two\n3 | three\n");
    expect(message?.content).toContain("The chunk deletes old.ts.");
    expect(message?.content).toContain("This is the last chunk.");
    // The one file with an earlier summary is updated from it; the deleted one isn't summarised.
    expect(message?.content).toContain("File summaries before the chunk:\n- src/a.ts: Holds three words.\n");
    expect(message?.content).not.toContain("- old.ts:");
    // Deleted files' folders aren't listed: nothing is left there for the chunk to describe.
    expect(message?.content).toContain("Folders: src\n");
  });
});

describe("countLines", () => {
  it.each([
    ["", 0],
    ["a", 1],
    ["a\n", 1],
    ["a\nb", 2],
    ["a\r\nb\r\n", 2],
  ])("counts %j as %d lines", (text, lines) => {
    expect(countLines(text)).toBe(lines);
  });
});
