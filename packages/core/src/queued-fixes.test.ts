import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it, vi } from "vitest";
import { smallChangeOf } from "./chunk-plan.js";
import { planSession } from "./planning.js";
import { prefetchNextChunk } from "./prefetch.js";
import {
  addPlannedFixes,
  placeFix,
  planQueuedFix,
  queueFix,
  requeueAddedFixes,
  waitingFixes,
  withdrawFix,
} from "./queued-fixes.js";
import { restartSession } from "./restart.js";
import { approve } from "./session.js";
import type { HarnessStore } from "./store.js";
import {
  deliveringProject,
  deliveryModels,
  explanationReply,
  filesReply,
  item,
  justInTimeProject,
  MAIN,
  OUTLINE,
  presentChunk,
  SUM_FUNCTION,
  SUM_V1,
  TEST,
} from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = process.env;

const CHANGE = {
  title: "Keep the transcript in its panel",
  brief: "The transcript runs off the screen; it should scroll inside its panel.",
  files: ["src/play.css"],
  verify: "Scroll the transcript.",
  checks: null,
};
const FIX = {
  request: "the transcript runs off the screen",
  change: CHANGE,
  estimatedLines: 20,
  place: "last" as const,
};
const PLANNED = {
  title: "Scroll the transcript in its panel",
  intent: "The transcript ran off the screen; it now scrolls.",
  files: ["src/play.css"],
  verify: "Scroll the transcript.",
  estLines: 12,
  items: [item("transcript panel", "src/play.css")],
};

/** A just-in-time project whose first chunk waits for a decision. */
async function onShow() {
  const project = await justInTimeProject(await tempDir());
  const models = deliveryModels([explanationReply("src/sum.mjs", 1, true)], [filesReply({ "src/sum.mjs": SUM_V1 })]);
  await presentChunk(project.root, { providerFor: models.providerFor, env });
  return project;
}

const planWith = async (root: string, ...chunks: unknown[]) => {
  const chunker = scriptedProvider(chunks.length === 0 ? [] : [JSON.stringify({ chunks })]);
  const isPlanned = await planQueuedFix(root, { providerFor: () => chunker.provider });
  return { isPlanned, requests: chunker.requests };
};
const titles = async (store: HarnessStore) => (await store.readPlan()).chunks.map((c: PlanChunk) => c.title);

describe("queued fixes", () => {
  it("plans a fix in one call and adds it last, leaving the chunk on show and a prefetched one as they are", async () => {
    const { root, store } = await onShow();
    const next = deliveryModels(
      [explanationReply("src/main.mjs", 2, false)],
      [filesReply({ "src/main.mjs": MAIN, "test.mjs": TEST })],
    );
    await prefetchNextChunk(root, { providerFor: next.providerFor, env });
    const [cursor, chunk] = [await store.readCursor(), await store.readChunk("001")];

    await queueFix(root, FIX);
    const { isPlanned, requests } = await planWith(root, PLANNED);
    expect(isPlanned).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.messages[0]?.content).toContain("the transcript runs off the screen");
    expect((await store.readPlan()).chunks).toHaveLength(2);

    const added = await addPlannedFixes(root);

    expect(added.last).toMatchObject([
      { id: "003", title: PLANNED.title, status: "pending", addedFix: { id: "fix-1", request: FIX.request } },
    ]);
    expect((await store.readPlan()).chunks.map((c) => c.id)).toEqual(["001", "002", "003"]);
    expect(await store.readCursor()).toEqual(cursor);
    expect(await store.readChunk("001")).toEqual(chunk);
    expect(await waitingFixes(root)).toEqual([]);
    expect(await prefetchNextChunk(root, { providerFor: next.providerFor, env })).toEqual({
      outcome: "not-needed",
      reason: "already-prefetched",
    });
  });

  it("waits for the user to say where a fix goes, but not once the plan has no other chunk left", async () => {
    const { root, store } = await onShow();
    await queueFix(root, { ...FIX, place: undefined });
    await planWith(root, PLANNED);
    expect(await waitingFixes(root)).toMatchObject([{ id: "fix-1", asksPlace: true }]);
    expect(await addPlannedFixes(root)).toEqual({ next: [], last: [] });
    expect(await titles(store)).toHaveLength(2);

    const { chunks } = await store.readPlan();
    await store.writePlan({ chunks: chunks.slice(0, 1) });
    expect(await waitingFixes(root)).toMatchObject([{ id: "fix-1", asksPlace: false }]);
    expect((await addPlannedFixes(root)).last).toMatchObject([{ title: PLANNED.title }]);
  });

  it("puts a fix wanted next before a chunk that is already written, which is then moved onto it", async () => {
    const { root, store } = await onShow();
    const ahead = deliveryModels(
      [explanationReply("src/main.mjs", 2, false)],
      [filesReply({ "src/main.mjs": MAIN, "test.mjs": TEST })],
    );
    await prefetchNextChunk(root, { providerFor: ahead.providerFor, env });
    await queueFix(root, { ...FIX, place: undefined });
    await planWith(root, { ...PLANNED, files: ["src/sum.mjs"], items: [item("sum", "src/sum.mjs")] });
    await placeFix(root, "fix-1", "next");

    expect((await addPlannedFixes(root)).next).toMatchObject([{ id: "003", title: PLANNED.title }]);

    expect((await store.readPlan()).chunks.map((c) => c.id)).toEqual(["001", "003", "002"]);
    await approve(root);
    const fix = deliveryModels(
      [explanationReply("src/sum.mjs", 3, true)],
      [filesReply({ "src/sum.mjs": SUM_FUNCTION })],
    );
    expect((await presentChunk(root, { providerFor: fix.providerFor, env })).planChunk.id).toBe("003");
    const unused = deliveryModels([], []);
    expect(await prefetchNextChunk(root, { providerFor: unused.providerFor, env })).toMatchObject({
      outcome: "prefetched",
      chunk: { id: "002" },
    });
    expect(unused.chunker.requests).toHaveLength(0);
  });

  it("goes to a fix wanted next first when the chunk before it was approved while it was planned", async () => {
    const { root, store } = await onShow();
    await queueFix(root, { ...FIX, place: "next" });
    await approve(root);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
    await planWith(root, PLANNED);

    await addPlannedFixes(root);

    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "003" });
    expect((await store.readPlan()).chunks.map((c) => c.id)).toEqual(["001", "003", "002"]);
  });

  it("moves a fix that is in the plan already", async () => {
    const { root, store } = await onShow();
    await queueFix(root, FIX);
    await planWith(root, PLANNED);
    await addPlannedFixes(root);

    expect(await placeFix(root, "003", "next")).toBe(PLANNED.title);
    await addPlannedFixes(root);

    expect(await titles(store)).toEqual([expect.any(String), PLANNED.title, expect.any(String)]);
    await expect(placeFix(root, "002", "last")).rejects.toThrow("no longer waiting");
  });

  it("keeps the user's order: a planned fix waits for the ones asked for before it", async () => {
    const { root, store } = await onShow();
    await queueFix(root, FIX);
    await queueFix(root, { ...FIX, request: "the footer overlaps" });
    await planWith(root, PLANNED);
    await planWith(root, { ...PLANNED, title: "Move the footer down" });
    expect((await planWith(root)).isPlanned).toBe(false);

    await addPlannedFixes(root);

    expect((await titles(store)).slice(2)).toEqual([PLANNED.title, "Move the footer down"]);
  });

  it("gives each separate problem in one message its own chunk, also after they went back to the queue", async () => {
    const { root, store } = await onShow();
    await queueFix(root, { ...FIX, request: "the transcript runs off the screen and the footer overlaps" });
    await planWith(root, PLANNED, { ...PLANNED, title: "Move the footer down" });
    await addPlannedFixes(root);
    await requeueAddedFixes(store);
    expect(await titles(store)).toHaveLength(2);

    await addPlannedFixes(root);

    expect((await store.readPlan()).chunks.slice(2)).toMatchObject([
      { id: "003", title: PLANNED.title, addedFix: { isPart: true } },
      { id: "004", title: "Move the footer down", addedFix: { isPart: true } },
    ]);
  });

  it("plans the fix from the chat's read of it when the model fails, so it isn't lost", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { root } = await onShow();
    await queueFix(root, FIX);

    expect((await planWith(root)).isPlanned).toBe(true);

    expect((await addPlannedFixes(root)).last).toMatchObject([
      { title: CHANGE.title, intent: CHANGE.brief, files: CHANGE.files, estLines: 20 },
    ]);
  });

  it("goes on from DONE to the fix when every other chunk was approved while it was planned", async () => {
    const { root, store } = await onShow();
    await queueFix(root, FIX);
    await approve(root);
    const models = deliveryModels(
      [explanationReply("src/main.mjs", 2, false)],
      [filesReply({ "src/main.mjs": MAIN, "test.mjs": TEST })],
    );
    await presentChunk(root, { providerFor: models.providerFor, env });
    await approve(root);
    expect((await store.readCursor()).phase).toBe("DONE");

    await planWith(root, { ...PLANNED, files: ["src/sum.mjs"], items: [item("sum", "src/sum.mjs")] });
    await addPlannedFixes(root);

    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "003" });
    const fix = deliveryModels(
      [explanationReply("src/sum.mjs", 3, false)],
      [filesReply({ "src/sum.mjs": SUM_FUNCTION })],
    );
    const shown = await presentChunk(root, { providerFor: fix.providerFor, env });
    expect(shown.planChunk.id).toBe("003");
    expect(fix.chunker.requests[0]?.messages[0]?.content).toContain(`What they asked for:\n${FIX.request}`);
  });

  it("doesn't add a fix twice when it was interrupted before leaving the queue", async () => {
    const { root, store } = await onShow();
    await queueFix(root, FIX);
    await planWith(root, PLANNED);
    const queued = await store.readQueuedFixes();
    await addPlannedFixes(root);
    await store.writeQueuedFixes(queued);

    expect(await addPlannedFixes(root)).toEqual({ next: [], last: [] });

    expect(await titles(store)).toHaveLength(3);
    expect(await waitingFixes(root)).toEqual([]);
  });

  it("withdraws a fix from the queue or the plan, and nothing else", async () => {
    const { root, store } = await onShow();
    await queueFix(root, FIX);
    expect(await withdrawFix(root, "fix-1")).toBe(CHANGE.title);
    await queueFix(root, FIX);
    await planWith(root, PLANNED);
    await addPlannedFixes(root);

    expect(await withdrawFix(root, "002")).toBeUndefined();
    expect(await withdrawFix(root, "003")).toBe(PLANNED.title);

    expect(await titles(store)).toHaveLength(2);
  });

  it("carries an added fix over to a new plan, and drops it when the user starts fresh", async () => {
    const { root, store } = await onShow();
    await queueFix(root, FIX);
    await planWith(root, PLANNED);
    await addPlannedFixes(root);
    await restartSession(root, "plan");
    const chunker = scriptedProvider([JSON.stringify(OUTLINE)]);
    await planSession(root, { providerFor: () => chunker.provider, env, feedback: "again", fresh: true });
    expect(await titles(store)).toHaveLength(2);
    expect(await waitingFixes(root)).toEqual([]);

    await approve(root);
    expect((await addPlannedFixes(root)).last).toMatchObject([{ id: "003", title: PLANNED.title }]);

    await restartSession(root, "fresh");
    expect(await store.readQueuedFixes()).toEqual({ fixes: [] });
  });

  it("refuses a plan whose code was written ahead of time", async () => {
    const { root } = await deliveringProject(await tempDir());
    await expect(queueFix(root, FIX)).rejects.toThrow("written ahead of time");
  });

  it("leaves a small change a small change after a fix is added to it", async () => {
    const { root, store } = await onShow();
    await queueFix(root, FIX);
    await planWith(root, PLANNED);
    await addPlannedFixes(root);
    const { chunks } = await store.readPlan();
    const [first, , fix] = chunks;
    if (!first || !fix) throw new Error("expected three chunks");
    const small = { ...first, wholeRequest: true as const };

    expect(smallChangeOf({ chunks: [small, fix] })).toEqual(small);
    await requeueAddedFixes(store);
    expect(await titles(store)).toHaveLength(2);
  });
});
