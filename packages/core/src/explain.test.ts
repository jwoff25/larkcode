import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { countLines, type ExplainedFile, explainPrompt, explanationSchema } from "./explain.js";

const files: ExplainedFile[] = [
  { path: "src/a.ts", content: "one\ntwo\nthree\n", patch: "+one\n+two\n+three\n" },
  { path: "old.ts", content: undefined, patch: "-gone\n" },
];

const explanation = (extra: Record<string, unknown> = {}) => ({
  summary: "Adds a.",
  annotations: [{ file: "src/a.ts", range: { startLine: 1, endLine: 3 }, kind: "block", text: "All of it." }],
  whyNotes: [],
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
    });

    expect(message?.content).toContain("Depth: brief.");
    expect(message?.content).toContain("Chunk 2 of 2 (002): Add a");
    expect(message?.content).toContain("src/a.ts after the chunk:\n1 | one\n2 | two\n3 | three\n");
    expect(message?.content).toContain("The chunk deletes old.ts.");
    expect(message?.content).toContain("This is the last chunk.");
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
