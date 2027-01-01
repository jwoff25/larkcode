import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectStateDir } from "./state-dir.js";
import type { HarnessStore } from "./store.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk, SUM_V1 } from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";
import { checkWrite, findHarnessRoot } from "./write-guard.js";

const tempDir = useTempDirs();

/** A project with chunk 001 (src/sum.mjs, one line) presented and waiting for a decision, in learn mode (budget 200). */
async function presentedProject(): Promise<{ root: string; store: HarnessStore }> {
  const project = await deliveringProject(await tempDir());
  await presentChunk(project.root, { ...deliveryModels(EXPLANATIONS), env: process.env });
  return project;
}

const lines = (count: number) => Array.from({ length: count }, (_, i) => `export const v${i} = ${i};\n`).join("");
const reasonOf = (decision: Awaited<ReturnType<typeof checkWrite>>) =>
  decision.allowed ? "(allowed)" : decision.reason;

describe("checkWrite", () => {
  it("allows a small edit to the current chunk's file", async () => {
    const { root } = await presentedProject();

    const decision = await checkWrite(root, {
      path: join(root, "src", "sum.mjs"),
      content: `// Adds two numbers.\n${SUM_V1}`,
    });

    expect(decision).toEqual({ allowed: true });
  });

  it("refuses a file outside the current chunk", async () => {
    const { root } = await presentedProject();

    const decision = await checkWrite(root, { path: join(root, "src", "main.mjs"), content: "export {};\n" });

    expect(decision.allowed).toBe(false);
    expect(reasonOf(decision)).toContain(
      'src/main.mjs isn\'t part of the current chunk ("Chunk 001"), which changes only src/sum.mjs',
    );
  });

  it("refuses an edit that takes the chunk over its line budget", async () => {
    const { root } = await presentedProject();

    const decision = await checkWrite(root, { path: join(root, "src", "sum.mjs"), content: lines(210) });

    expect(decision.allowed).toBe(false);
    // 210 lines added, the chunk's one line removed.
    expect(reasonOf(decision)).toContain('211 changed lines on top of the current chunk ("Chunk 001")');
    expect(reasonOf(decision)).toContain("over the chunk budget of 200");
  });

  it("counts edits already in the chunk's files towards the budget", async () => {
    const { root } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), `${SUM_V1}${lines(195)}`);

    const decision = await checkWrite(root, { path: join(root, "src", "sum.mjs"), content: `${SUM_V1}${lines(205)}` });

    expect(reasonOf(decision)).toContain("205 changed lines");
  });

  it("allows an edit that shrinks a change already over the budget", async () => {
    const { root } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), `${SUM_V1}${lines(230)}`);

    const decision = await checkWrite(root, { path: join(root, "src", "sum.mjs"), content: `${SUM_V1}${lines(210)}` });

    expect(decision).toEqual({ allowed: true });
  });

  it("checks only the file when the tool doesn't say what the file will contain", async () => {
    const { root } = await presentedProject();

    expect(await checkWrite(root, { path: join(root, "src", "sum.mjs") })).toEqual({ allowed: true });
    expect((await checkWrite(root, { path: join(root, "notes.ipynb") })).allowed).toBe(false);
  });

  it("refuses project files before a chunk is presented, with the next step", async () => {
    const { root } = await deliveringProject(await tempDir());

    const decision = await checkWrite(root, { path: join(root, "src", "sum.mjs"), content: SUM_V1 });

    expect(decision.allowed).toBe(false);
    expect(reasonOf(decision)).toContain("the LarkCode session is at GENERATE_CHUNK");
    expect(reasonOf(decision)).toContain('Run "larkcode next" to see the next chunk.');
  });

  it("allows any write once every chunk is approved", async () => {
    const { root, store } = await presentedProject();
    await store.writeCursor({ ...(await store.readCursor()), phase: "DONE" });

    expect(await checkWrite(root, { path: join(root, "src", "extra.mjs"), content: lines(200) })).toEqual({
      allowed: true,
    });
  });

  it("allows files outside the project", async () => {
    const { root } = await presentedProject();
    const elsewhere = await tempDir();

    expect(await checkWrite(root, { path: join(elsewhere, "notes.md"), content: lines(500) })).toEqual({
      allowed: true,
    });
  });

  it("refuses LarkCode's state files but allows conventions.md", async () => {
    const { root } = await presentedProject();

    const plan = await checkWrite(root, { path: join(projectStateDir(root), "plan.json"), content: "{}" });
    const spec = await checkWrite(root, { path: join(projectStateDir(root), "spec.md"), content: "# Spec\n" });
    const conventions = await checkWrite(root, {
      path: join(projectStateDir(root), "conventions.md"),
      content: "Tabs.\n",
    });

    expect(reasonOf(plan)).toContain("plan.json is LarkCode's own state");
    expect(spec.allowed).toBe(false);
    expect(conventions).toEqual({ allowed: true });
  });

  it("allows spec.md while the spec is being reviewed", async () => {
    const { root, store } = await presentedProject();
    await store.writeCursor({ chunkId: null, phase: "SPEC_REVIEW", approvedSha: null, attempt: 0 });

    expect(await checkWrite(root, { path: join(projectStateDir(root), "spec.md"), content: "# Spec\n" })).toEqual({
      allowed: true,
    });
  });

  it("matches files reached through a link to the project folder", async () => {
    const { root } = await presentedProject();
    const link = join(await tempDir(), "linked");
    await symlink(root, link, "junction");

    const decision = await checkWrite(link, { path: join(root, "src", "main.mjs"), content: "export {};\n" });

    expect(decision.allowed).toBe(false);
  });
});

describe("findHarnessRoot", () => {
  it("finds the project from a folder inside it", async () => {
    const { root } = await deliveringProject(await tempDir());
    await mkdir(join(root, "src", "deep"), { recursive: true });

    expect(await findHarnessRoot(join(root, "src", "deep"))).toBe(root);
  });

  it("returns undefined outside any LarkCode project", async () => {
    expect(await findHarnessRoot(await tempDir())).toBeUndefined();
  });
});
