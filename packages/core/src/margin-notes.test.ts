import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GitHelper } from "./git.js";
import { initHarness } from "./init.js";
import {
  hashBlock,
  locateBlock,
  type MarginNoteDraft,
  noteLines,
  readMarginNotes,
  saveChunkNotes,
  saveMarginNotes,
} from "./margin-notes.js";
import { approve } from "./session.js";
import { projectStateDir } from "./state-dir.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk, SUM_V1 } from "./test-fixtures.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const CODE = "function add(a, b) {\n  return a + b;\n}\n\nfunction sub(a, b) {\n  return a - b;\n}\n";

async function projectWith(files: Record<string, string>): Promise<string> {
  const root = await tempDir();
  await makeRepoWithCommit(root);
  await initHarness(root);
  for (const [path, content] of Object.entries(files)) await writeFile(join(root, path), content);
  return root;
}

const draft = (overrides: Partial<MarginNoteDraft> = {}): MarginNoteDraft => ({
  file: "math.js",
  range: { startLine: 5, endLine: 7 },
  kind: "block",
  text: "Subtracts b from a.",
  source: "explain",
  content: CODE,
  ...overrides,
});

describe("noteLines and locateBlock", () => {
  it("ignores line endings and trailing spaces, and a final newline adds no line", () => {
    expect(noteLines("a  \r\nb\n")).toEqual(["a", "b"]);
    expect(hashBlock(noteLines("x\r\ny \n"))).toBe(hashBlock(["x", "y"]));
  });

  it("finds a block where it was, where it moved to, and nowhere once it changed", () => {
    const lines = noteLines(CODE);
    const note = { range: { startLine: 5, endLine: 7 }, blockHash: hashBlock(lines.slice(4, 7)) };
    expect(locateBlock(lines, note)).toEqual({ startLine: 5, endLine: 7 });
    expect(locateBlock(["// header", "", ...lines], note)).toEqual({ startLine: 7, endLine: 9 });
    expect(locateBlock(noteLines(CODE.replace("a - b", "b - a")), note)).toBeUndefined();
    expect(locateBlock(lines.slice(0, 4), note)).toBeUndefined();
  });

  it("picks the copy of a repeated block nearest to where the note was", () => {
    const lines = ["x", "dup", "y", "y", "y", "dup"];
    expect(locateBlock(lines, { range: { startLine: 5, endLine: 5 }, blockHash: hashBlock(["dup"]) })).toEqual({
      startLine: 6,
      endLine: 6,
    });
  });
});

describe("saveMarginNotes and readMarginNotes", () => {
  it("saves notes anchored to their block, and follows the block when code is added above it", async () => {
    const root = await projectWith({ "math.js": CODE });
    const now = () => new Date("2026-12-10T10:00:00.000Z");

    const { saved, skipped } = await saveMarginNotes(root, [draft()], { now });

    expect(skipped).toBe(0);
    expect(saved).toEqual([
      expect.objectContaining({ id: "n1", file: "math.js", range: { startLine: 5, endLine: 7 }, source: "explain" }),
    ]);
    await writeFile(join(root, "math.js"), `// Maths helpers\n\n${CODE}`);
    expect((await readMarginNotes(root, "math.js")).map((n) => n.range)).toEqual([{ startLine: 7, endLine: 9 }]);
  });

  it("drops a note once its code is modified or deleted, and forgets it on the next save", async () => {
    const root = await projectWith({ "math.js": CODE, "other.js": "export const x = 1;\n" });
    await saveMarginNotes(root, [draft(), draft({ range: { startLine: 1, endLine: 3 }, text: "Adds." })]);

    await writeFile(join(root, "math.js"), CODE.replace("a - b", "a - b - 0"));
    expect((await readMarginNotes(root)).map((n) => n.text)).toEqual(["Adds."]);

    await rm(join(root, "math.js"));
    expect(await readMarginNotes(root)).toEqual([]);
    // Reading changes nothing on disk; the next save prunes.
    expect((await new HarnessStore(root).readMarginNotes()).notes).toHaveLength(2);
    await saveMarginNotes(root, [
      draft({ file: "other.js", range: { startLine: 1, endLine: 1 }, content: "export const x = 1;\n" }),
    ]);
    expect((await new HarnessStore(root).readMarginNotes()).notes.map((n) => n.file)).toEqual(["other.js"]);
  });

  it("skips blank blocks, ranges outside the file and code that changed since the note was written", async () => {
    const root = await projectWith({ "math.js": CODE });
    const result = await saveMarginNotes(root, [
      draft({ range: { startLine: 4, endLine: 4 } }),
      draft({ range: { startLine: 6, endLine: 40 } }),
      draft({ content: CODE.replace("a - b", "b - a") }),
      draft({ file: "missing.js" }),
    ]);
    expect(result).toEqual({ saved: [], skipped: 4 });
    expect(JSON.parse(await readFile(join(projectStateDir(root), HARNESS_FILES.marginNotes), "utf8"))).toEqual({
      notes: [],
    });
  });

  it("replaces an identical note instead of keeping both, and keeps different notes on one block", async () => {
    const root = await projectWith({ "math.js": CODE });
    await saveMarginNotes(root, [draft()]);
    await saveMarginNotes(root, [draft(), draft({ kind: "why", text: "Kept separate from add for clarity." })]);
    const notes = await readMarginNotes(root);
    expect(notes.map((n) => [n.id, n.kind])).toEqual([
      ["n2", "block"],
      ["n3", "why"],
    ]);
  });

  it("serialises concurrent saves so neither loses the other's notes", async () => {
    const root = await projectWith({ "math.js": CODE });
    await Promise.all([
      saveMarginNotes(root, [draft()]),
      saveMarginNotes(root, [draft({ range: { startLine: 1, endLine: 3 }, text: "Adds." })]),
    ]);
    expect(await readMarginNotes(root)).toHaveLength(2);
  });
});

describe("chunk explanations as margin notes", () => {
  it("keeps an approved chunk's annotations, which outlive the chunk until its code changes", async () => {
    const { root } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    await presentChunk(root, { providerFor, env: process.env });

    // Nothing is kept while the chunk waits for a decision.
    expect(await readMarginNotes(root)).toEqual([]);
    const result = await approve(root);

    expect(result).toMatchObject({ approved: "chunk" });
    expect(result.approved === "chunk" && result.notesWarning).toBeFalsy();
    expect(await readMarginNotes(root)).toEqual([
      expect.objectContaining({
        file: "src/sum.mjs",
        range: { startLine: 1, endLine: 1 },
        source: "chunk",
        chunkId: "001",
        text: "What this does.",
      }),
    ]);
    await writeFile(join(root, "src/sum.mjs"), SUM_V1.replace("a + b", "b + a"));
    expect(await readMarginNotes(root)).toEqual([]);
  });

  it("replaces a chunk's earlier note on the same block when the chunk is approved again", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    const { chunk } = await presentChunk(root, { providerFor, env: process.env });
    const git = new GitHelper(root);

    await saveChunkNotes(root, git, chunk);
    await saveChunkNotes(root, git, {
      ...chunk,
      annotations: chunk.annotations.map((a) => ({ ...a, text: "Explained again." })),
    });

    expect((await store.readMarginNotes()).notes.map((n) => n.text)).toEqual(["Explained again."]);
  });
});
