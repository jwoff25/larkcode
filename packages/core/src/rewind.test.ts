import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CHECKPOINT_REF_PREFIX } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { nextChunk } from "./delivery.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, SUM_V1 } from "./test-fixtures.js";
import { git, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = process.env;
const readProjectFile = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");
const exists = (root: string, path: string) =>
  readProjectFile(root, path).then(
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

describe("back", () => {
  it("takes the presented chunk out of the files and reopens the previous chunk", async () => {
    const { root, store } = await presentedAt(1);
    expect(await exists(root, "src/main.mjs")).toBe(true);

    const result = await back(root);

    expect(result).toMatchObject({ undone: { chunkId: "002", files: ["src/main.mjs"] }, reopened: { id: "001" } });
    expect(await exists(root, "src/main.mjs")).toBe(false);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    const answerKey = await store.readAnswerKey();
    expect(await store.readCursor()).toEqual({
      phase: "AWAIT_DECISION",
      chunkId: "001",
      approvedSha: answerKey.baseSha,
      attempt: 0,
    });
    // An approved chunk stays approved when the user goes back to look at it.
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "pending", "pending"]);
  });

  it("goes back to the plan from the first chunk", async () => {
    const { root, store } = await presentedAt(0);

    const result = await back(root);

    expect(result).toMatchObject({ undone: { chunkId: "001" }, reopened: undefined });
    expect(await exists(root, "src/sum.mjs")).toBe(false);
    expect(await store.readCursor()).toMatchObject({ phase: "PLAN_REVIEW", chunkId: null });
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["pending", "pending", "pending"]);
  });

  it("puts a changed file back as it was before the chunk, and then the chunk can be approved again", async () => {
    const { root, store } = await presentedAt(2);
    expect(await readProjectFile(root, "src/sum.mjs")).not.toBe(SUM_V1);

    await back(root);

    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await exists(root, "test.mjs")).toBe(false);
    const chunk001 = git(root, "rev-parse", `${CHECKPOINT_REF_PREFIX}chunk-001`);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "002", approvedSha: chunk001 });
    expect(await approve(root)).toMatchObject({ approved: "chunk", chunkId: "002", nextChunk: { id: "003" } });
  });

  it("refuses to lose the user's changes to the chunk's files unless told to discard them", async () => {
    const { root } = await presentedAt(0);
    await writeFile(join(root, "src", "sum.mjs"), "// mine\n");

    await expect(back(root)).rejects.toThrow(
      /You've changed src\/sum\.mjs since this chunk was presented.*--discard-edits/s,
    );
    expect(await readProjectFile(root, "src/sum.mjs")).toBe("// mine\n");

    await back(root, { discardEdits: true });
    expect(await exists(root, "src/sum.mjs")).toBe(false);
  });

  it("reopens the previous chunk without touching files when the next one isn't written yet", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await nextChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    await approve(root);

    expect(await back(root)).toMatchObject({ undone: undefined, reopened: { id: "001" } });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
  });

  it("reopens the last chunk from DONE", async () => {
    const { root, store } = await presentedAt(2);
    await approve(root);

    expect(await back(root)).toMatchObject({ undone: undefined, reopened: { id: "003" } });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "003" });
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "approved", "approved"]);
  });

  it("refuses before delivery has started", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await store.writeCursor({ ...(await store.readCursor()), phase: "PLAN_REVIEW" });

    await expect(back(root)).rejects.toThrow(/Can't go back now: the session is at PLAN_REVIEW\./);
  });
});
