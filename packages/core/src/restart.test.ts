import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ANSWER_KEY_REF } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { nextChunk } from "./delivery.js";
import { LarkCodeError } from "./errors.js";
import { initHarness } from "./init.js";
import { reject } from "./reject.js";
import { BEFORE_RESTART_REF, goToChunk, restartSession } from "./restart.js";
import { approve } from "./session.js";
import { HARNESS_FILES } from "./store.js";
import { SPEC_TEMPLATE } from "./templates.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, SUM_V1 } from "./test-fixtures.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = process.env;
const readProjectFile = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** A delivering project with the first `approved` chunks approved and the next one presented. */
async function presentedAt(approved: number) {
  const { root, store } = await deliveringProject(await tempDir());
  const { providerFor } = deliveryModels(EXPLANATIONS);
  for (let i = 0; i < approved; i++) {
    await nextChunk(root, { providerFor, env });
    await approve(root);
  }
  await nextChunk(root, { providerFor, env });
  return { root, store };
}

describe("restartSession", () => {
  it("goes from a chunk's decision back to the plan's review, taking every chunk out of the files", async () => {
    const { root, store } = await presentedAt(2);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "003" });

    const result = await restartSession(root, "plan");

    expect(result).toMatchObject({ moved: true, phase: "PLAN_REVIEW", undoneChunks: 3 });
    const answerKey = await store.readAnswerKey();
    expect(await store.readCursor()).toEqual({
      phase: "PLAN_REVIEW",
      chunkId: null,
      approvedSha: answerKey.baseSha,
      attempt: 0,
    });
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["pending", "pending", "pending"]);
    expect(await exists(join(root, "src", "sum.mjs"))).toBe(false);
    expect(await exists(store.path("chunks"))).toBe(false);
  });

  it("saves everything as it was in a checkpoint first", async () => {
    const { root } = await presentedAt(1);
    await writeFile(join(root, "src", "main.mjs"), "// my own edit\n");

    const result = await restartSession(root, "plan");

    expect(result.saved?.ref).toBe(BEFORE_RESTART_REF);
    const sha = result.saved?.sha ?? "";
    expect(git(root, "show", `${sha}:src/main.mjs`)).toBe("// my own edit");
    expect(git(root, "show", `${sha}:src/sum.mjs`)).toBe(SUM_V1.trim());
    expect(git(root, "show", `${sha}:.harness/cursor.json`)).toContain('"AWAIT_DECISION"');
  });

  it("forgets rejected approaches, so the plan starts fresh", async () => {
    const { root, store } = await presentedAt(0);
    await reject(root, { reason: "too terse" });
    expect((await store.readPlan()).chunks[0]?.attempts).toHaveLength(1);

    await restartSession(root, "plan");

    expect((await store.readPlan()).chunks[0]?.attempts).toEqual([]);
    expect(await store.readCursor()).toMatchObject({ phase: "PLAN_REVIEW" });
  });

  it("lets the plan be approved again and delivers the first chunk afresh", async () => {
    const { root, store } = await presentedAt(1);
    await restartSession(root, "plan");

    await approve(root);
    const { providerFor } = deliveryModels(EXPLANATIONS);
    const shown = await nextChunk(root, { providerFor, env });

    expect(shown).toMatchObject({ isNew: true, planChunk: { id: "001" } });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
  });

  it("goes back to the spec's review, dropping the plan and the answer key", async () => {
    const { root, store } = await presentedAt(1);
    const spec = await store.readText(HARNESS_FILES.spec);

    const result = await restartSession(root, "spec");

    expect(result).toMatchObject({ moved: true, phase: "SPEC_REVIEW", undoneChunks: 2 });
    expect(await store.readCursor()).toMatchObject({ phase: "SPEC_REVIEW", chunkId: null });
    expect((await store.readPlan()).chunks).toEqual([]);
    expect(await exists(store.path(HARNESS_FILES.answerKey))).toBe(false);
    expect(await store.readText(HARNESS_FILES.spec)).toBe(spec);
    expect(() => git(root, "rev-parse", "--verify", "--quiet", ANSWER_KEY_REF)).toThrow();
    // Approving the spec again starts the answer key over.
    await approve(root);
    expect(await store.readCursor()).toMatchObject({ phase: "ANSWER_KEY" });
  });

  it("starts a fresh task from any phase, clearing the request and the spec", async () => {
    const { root, store } = await presentedAt(0);

    const result = await restartSession(root, "fresh");

    expect(result).toMatchObject({ moved: true, phase: "SPEC" });
    expect(await store.readCursor()).toMatchObject({ phase: "SPEC", chunkId: null });
    expect(await store.readText(HARNESS_FILES.spec)).toBe(SPEC_TEMPLATE);
    expect(await exists(store.path(HARNESS_FILES.request))).toBe(false);
    expect(await exists(join(root, "src", "sum.mjs"))).toBe(false);
  });

  it("does nothing when the session is already there", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await restartSession(root, "plan");
    const before = await store.readCursor();

    expect(await restartSession(root, "plan")).toMatchObject({ moved: false, saved: undefined });
    expect(await store.readCursor()).toEqual(before);
  });

  it("refuses to start over from a plan or spec that doesn't exist yet", async () => {
    const root = await tempDir();
    await makeRepoWithCommit(root);
    await initHarness(root);

    await expect(restartSession(root, "plan")).rejects.toThrow(LarkCodeError);
    await expect(restartSession(root, "spec")).rejects.toThrow(/no spec/);
  });
});

describe("goToChunk", () => {
  it("reopens an earlier chunk, undoing the later ones, so the task continues from there", async () => {
    const { root, store } = await presentedAt(2);

    const result = await goToChunk(root, "001");

    expect(result).toMatchObject({ moved: true, phase: "AWAIT_DECISION", undoneChunks: 2, reopened: { id: "001" } });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect(await exists(join(root, "src", "main.mjs"))).toBe(false);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["presented", "pending", "pending"]);
  });

  it("works from DONE", async () => {
    const { root, store } = await presentedAt(2);
    await approve(root);
    expect(await store.readCursor()).toMatchObject({ phase: "DONE" });

    const result = await goToChunk(root, "002");

    expect(result.reopened.id).toBe("002");
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "002" });
  });

  it("refuses a chunk that hasn't been delivered yet, or isn't in the plan", async () => {
    const { root } = await presentedAt(0);

    await expect(goToChunk(root, "003")).rejects.toThrow(/hasn't been delivered yet/);
    await expect(goToChunk(root, "042")).rejects.toThrow(/no chunk 042/);
  });

  it("does nothing for the chunk already on show", async () => {
    const { root } = await presentedAt(1);

    expect(await goToChunk(root, "002")).toMatchObject({ moved: false, reopened: { id: "002" } });
  });
});
