import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { countLines, type ExplainedFile, explainPrompt, explanationSchema, renderChangedFile } from "./explain.js";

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

  const tidied = (extra: Record<string, unknown>, hasNext = true) =>
    explanationSchema(files, hasNext).parse(explanation(extra));
  const at = (file: string, startLine: number, endLine: number) => ({ file, range: { startLine, endLine } });
  const note = { kind: "line", text: "Note." };

  it("puts right, without the model, notes that run past a file's end or point outside the chunk", () => {
    const annotations = [
      { ...note, ...at("src/a.ts", 2, 9) },
      { ...note, ...at("src/a.ts", 7, 9) },
      { ...note, ...at("src/b.ts", 1, 1) },
      { ...note, ...at("old.ts", 1, 1) },
    ];
    expect(tidied({ annotations }).annotations).toEqual([{ ...note, ...at("src/a.ts", 2, 3) }]);
  });

  it.each([
    ["a file the chunk didn't change", at("src/b.ts", 1, 1), /annotate only files/],
    ["a deleted file", at("old.ts", 1, 1), /annotate only files/],
    ["lines past the end", at("src/a.ts", 4, 5), /has lines 1 to 3/],
  ])("asks again when the only annotation is on %s", (_name, where, message) => {
    const result = explanationSchema(files, true).safeParse(explanation({ annotations: [{ ...note, ...where }] }));
    expect(result.error?.issues.map((i) => i.message).join("\n")).toMatch(message);
  });

  it("requires next when another chunk follows, and drops it after the last", () => {
    expect(explanationSchema(files, true).safeParse(explanation({ next: null })).success).toBe(false);
    expect(tidied({}, false).next).toBeNull();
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

  const test = (covers: Record<string, unknown>, where = at("src/a.test.ts", 1, 2)) => ({
    name: "parses",
    ...where,
    covers: { name: "two", ...at("src/a.ts", 1, 1), ...covers },
  });

  it.each([
    ["past the end of the test file", test({}, at("src/a.test.ts", 2, 8)), [test({}, at("src/a.test.ts", 2, 2))]],
    ["in a file the chunk didn't change", test({}, at("src/c.test.ts", 1, 1)), []],
    ["of code without lines", test({ range: null }), [test(at("src/a.ts", 2, 2))]],
    ["of code past the end of its file", test(at("src/a.ts", 2, 9)), [test(at("src/a.ts", 2, 3))]],
    ["of lines that don't exist", test(at("src/a.ts", 8, 9)), [test(at("src/a.ts", 2, 2))]],
    ["of code outside the chunk", test({ file: "src/b.ts" }), [test({ file: "src/b.ts", range: null })]],
  ])("puts right a test %s", (_name, given, expected) => {
    expect(tidied({ unitTests: [given] }).unitTests).toEqual(expected);
  });

  it("finds where tested code is declared rather than first mentioned", () => {
    const content = "// save() writes it\nexport class Store {}\nexport async function save() {}\n";
    const [found] = explanationSchema([{ path: "src/a.ts", content, patch: "" }], true).parse(
      explanation({ unitTests: [test({ name: "Store.save()", range: null }, at("src/a.ts", 1, 1))] }),
    ).unitTests;
    expect(found?.covers.range).toEqual({ startLine: 3, endLine: 3 });
  });

  it("asks again for tested code whose lines it can't find", () => {
    const result = explanationSchema(files, true).safeParse(
      explanation({ unitTests: [test({ name: "missing", range: null })] }),
    );
    expect(result.error?.issues[0]?.message).toMatch(/give the tested code's lines/);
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

  it("drops purposes for files and folders the chunk didn't touch", () => {
    const filePurposes = ["src/a.ts", "src/b.ts", "old.ts"].map((file) => ({ file, purpose: "P." }));
    const folderPurposes = ["src", "lib"].map((folder) => ({ folder, purpose: "P." }));
    expect(tidied({ filePurposes, folderPurposes })).toMatchObject({
      filePurposes: [{ file: "src/a.ts" }],
      folderPurposes: [{ folder: "src" }],
    });
  });

  it("requires at least one annotation", () => {
    expect(explanationSchema(files, true).safeParse(explanation({ annotations: [] })).success).toBe(false);
  });
});

describe("renderChangedFile", () => {
  it("shows a changed file once, with its changes marked in it", () => {
    const patch = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@\n one\n-2\n+two\n three\n";
    expect(renderChangedFile({ path: "a.ts", content: "one\ntwo\nthree\n", patch })).toBe(
      "a.ts after the chunk (lines starting with + are new or changed, and lines starting with - were taken out, so " +
        "they have no number):\n 1 | one\n-  | 2\n+2 | two\n 3 | three",
    );
  });

  it("shows a new file without a diff that repeats it", () => {
    const patch = "diff --git a/a.ts b/a.ts\nnew file mode 100644\n--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1 @@\n+one\n";
    expect(renderChangedFile({ path: "a.ts", content: "one\n", patch })).toBe("a.ts, a new file:\n1 | one");
  });
});

describe("explainPrompt", () => {
  it("leaves the mocks' code out of the design", () => {
    const [message] = explainPrompt(files, false).render({
      spec: "# Spec\n\n### Mock 1: Home\n\n```mock desktop\n<main>Mocked</main>\n```\n",
      depth: "brief",
      chunk,
      position: { index: 1, total: 1 },
      files,
      nextChunk: undefined,
    });
    expect(message?.content).toContain("### Mock: Home");
    expect(message?.content).not.toContain("<main>Mocked</main>");
  });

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
