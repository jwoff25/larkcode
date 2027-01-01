import { describe, expect, it } from "vitest";
import { startSmallChange } from "./chat.js";
import { LarkCodeError } from "./errors.js";
import { initHarness } from "./init.js";
import { redoSmallChange } from "./small-change-redo.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { deliveringProject } from "./test-fixtures.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("redoSmallChange", () => {
  it("sets the change up again as one chunk, with what the user said on top", async () => {
    const root = await tempDir();
    await makeRepoWithCommit(root);
    await initHarness(root);
    const first = await startSmallChange(root, {
      request: "Use the logo",
      change: { title: "Use the logo", brief: "Show it.", files: ["index.html"], verify: "Look.", checks: null },
      estimatedLines: 12,
    });

    const { chunk } = await redoSmallChange(root, "The yellow one");

    expect(chunk).toMatchObject({
      ...first,
      intent: expect.stringMatching(/^Show it\.\n\nThe user saw .*this wins:\nThe yellow one$/),
    });
    const store = new HarnessStore(root);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "001" });
    expect(await store.readText(HARNESS_FILES.request)).toBe("Use the logo\n\nThe yellow one\n");
    await expect(store.readText(HARNESS_FILES.lld)).rejects.toThrow();
  });

  it("keeps a fix the user asked for meanwhile for the plan that comes next", async () => {
    const root = await tempDir();
    await makeRepoWithCommit(root);
    await initHarness(root);
    await startSmallChange(root, {
      request: "Use the logo",
      change: { title: "Use the logo", brief: "Show it.", files: ["index.html"], verify: "Look.", checks: null },
      estimatedLines: 12,
    });
    const store = new HarnessStore(root);
    const [first] = (await store.readPlan()).chunks;
    if (!first) throw new Error("the small change has no chunk");
    const addedFix = { id: "fix-1", request: "the footer overlaps" };
    await store.writePlan({
      chunks: [first, { ...first, id: "002", wholeRequest: undefined, addedFix }],
    });

    await redoSmallChange(root, "The yellow one");

    expect((await store.readPlan()).chunks.map((chunk) => chunk.id)).toEqual(["001"]);
    expect(await store.readQueuedFixes()).toMatchObject({ fixes: [{ id: "fix-1", planned: [{ addedFix }] }] });
  });

  it("refuses a task that was planned in chunks, and leaves it as it is", async () => {
    const { root } = await deliveringProject(await tempDir());
    const before = await new HarnessStore(root).readCursor();
    await expect(redoSmallChange(root, "x")).rejects.toThrow(LarkCodeError);
    expect(await new HarnessStore(root).readCursor()).toEqual(before);
  });
});
