import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nextChunk } from "./delivery.js";
import { forwardToChunk } from "./forward.js";
import { GitHelper } from "./git.js";
import { changedSinceApproval, keptChunksAfter } from "./kept-chunks.js";
import { goToChunk } from "./restart.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import {
  deliveringProject,
  deliveryModels,
  EXPLANATIONS,
  MAIN,
  presentChunk,
  reconcileModels,
  SUM_V1,
  styleReply,
} from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = process.env;
const readProjectFile = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");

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

/** Models that fail the test if any of them is asked anything. */
const noModels = () => ({ ...deliveryModels([]), env });

const statuses = async (store: Awaited<ReturnType<typeof presentedAt>>["store"]) =>
  (await store.readPlan()).chunks.map((c) => c.status);

describe("going back keeps the later chunks", () => {
  it("keeps an approved chunk approved, and moving on brings the later chunks back without the models", async () => {
    const { root, store } = await presentedAt(2);
    const third = await store.readChunk("003");

    await goToChunk(root, "001");

    expect(await statuses(store)).toEqual(["approved", "pending", "pending"]);
    expect(await keptChunksAfter(store, await store.readPlan(), 0)).toEqual([
      { chunkId: "002", isApproved: true },
      { chunkId: "003", isApproved: false },
    ]);
    expect(await approve(root)).toMatchObject({
      approved: "chunk",
      chunkId: "001",
      wasApproved: true,
      commit: { outcome: "unchanged" },
    });

    const second = await presentChunk(root, noModels());
    expect(second).toMatchObject({ planChunk: { id: "002", status: "approved" }, phase: "AWAIT_DECISION" });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "002" });
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);

    await approve(root);
    const last = await presentChunk(root, noModels());
    expect(last).toMatchObject({ planChunk: { id: "003", status: "presented" }, isNew: true });
    expect(last.chunk).toMatchObject({ summary: third.summary, annotations: third.annotations });
    expect(await statuses(store)).toEqual(["approved", "approved", "presented"]);
    expect(await keptChunksAfter(store, await store.readPlan(), 2)).toEqual([]);
  });

  it("keeps a chunk the user went back past before deciding on it", async () => {
    const { root, store } = await presentedAt(1);

    await back(root);
    await approve(root);
    const second = await presentChunk(root, noModels());

    expect(second).toMatchObject({ planChunk: { id: "002", status: "presented" }, isNew: true });
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
    expect(await store.tryReadPrefetch("002")).toBeUndefined();
  });

  it("writes the later chunks again, to approve again, once the user changes an approved chunk", async () => {
    const { root, store } = await presentedAt(2);
    await goToChunk(root, "001");
    const git = new GitHelper(root);
    expect(await changedSinceApproval(git, "001")).toBe(false);
    const edited = `// Adds two numbers.\n${SUM_V1}`;
    await writeFile(join(root, "src", "sum.mjs"), edited);
    expect(await changedSinceApproval(git, "001")).toBe(true);

    expect(await approve(root, reconcileModels([styleReply()]))).toMatchObject({
      approved: "chunk",
      hasEdits: true,
      wasApproved: false,
    });

    expect(await keptChunksAfter(store, await store.readPlan(), 0)).toEqual([]);
    const fixed = { files: [{ path: "src/main.mjs", content: MAIN }] };
    const { chunker, explainer, providerFor } = deliveryModels([EXPLANATIONS[1] ?? ""], [fixed]);
    const second = await presentChunk(root, { providerFor, env });
    expect(second).toMatchObject({ planChunk: { id: "002", status: "presented" }, chunk: { source: "regenerated" } });
    expect(chunker.requests).toHaveLength(1);
    expect(explainer.requests).toHaveLength(1);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(edited);
  });

  it("takes an approved chunk out as approved, the user's edits included, and brings it back that way", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await nextChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    const edited = `// Adds two numbers.\n${SUM_V1}`;
    await writeFile(join(root, "src", "sum.mjs"), edited);
    await approve(root, reconcileModels([styleReply()]));
    await nextChunk(root, {
      ...deliveryModels(EXPLANATIONS.slice(1), [{ files: [{ path: "src/main.mjs", content: MAIN }] }]),
      env,
    });
    await approve(root);
    await nextChunk(root, {
      ...deliveryModels(EXPLANATIONS.slice(2), [
        { files: [{ path: "src/sum.mjs", content: `${edited}export const double = (a) => sum(a, a);\n` }] },
      ]),
      env,
    });

    await goToChunk(root, "002");
    // Back with no discarding: the edits were approved, so they aren't the user's unsaved changes.
    await back(root);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(edited);

    await approve(root);
    await presentChunk(root, noModels());
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(edited);
  });
});

describe("forwardToChunk", () => {
  it("comes forward through the approved chunks to a kept one, without the models", async () => {
    const { root, store } = await presentedAt(2);
    await goToChunk(root, "001");

    const result = await forwardToChunk(root, "003", noModels());

    expect(result).toMatchObject({ reached: { id: "003" }, moved: 2 });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "003" });
    expect(await statuses(store)).toEqual(["approved", "approved", "presented"]);
  });

  it("refuses to go past an approved chunk the user changed, or one that waits for a decision", async () => {
    const { root } = await presentedAt(2);
    await goToChunk(root, "001");
    await writeFile(join(root, "src", "sum.mjs"), "// mine\n");

    await expect(forwardToChunk(root, "003", noModels())).rejects.toThrow(
      /You changed "Chunk 001" since you approved it/,
    );

    const waiting = await presentedAt(1);
    await back(waiting.root);
    await approve(waiting.root);
    await presentChunk(waiting.root, noModels());
    await expect(forwardToChunk(waiting.root, "003", noModels())).rejects.toThrow(/waits for your decision/);
  });
});
