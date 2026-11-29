import { scriptedProvider } from "@stepwise/providers/testing";
import { CHECKPOINT_REF_PREFIX, PhaseSchema, type Plan } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import { StepwiseError } from "./errors.js";
import { initHarness } from "./init.js";
import { moveTo, nextStepHint, requirePhase } from "./phases.js";
import { approve } from "./session.js";
import { writeSpec } from "./spec.js";
import { HarnessStore } from "./store.js";
import { git, specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

async function specReviewProject(): Promise<{ root: string; store: HarnessStore }> {
  const root = await tempDir();
  await initHarness(root);
  const { provider } = scriptedProvider([JSON.stringify(specDraftFixture({ test: ["npm", "test"] }))]);
  await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: () => provider });
  return { root, store: new HarnessStore(root) };
}

const onePlan: Plan = {
  chunks: [
    {
      id: "001",
      title: "Add countWords",
      intent: "The core function.",
      files: ["src/count.mjs"],
      estLines: 12,
      dependsOn: [],
      verify: "node --test",
      status: "pending",
      attempts: [],
      boilerplate: false,
    },
  ],
};

describe("approve", () => {
  it("approves the spec: takes the spec checkpoint, including spec.md, and moves to ANSWER_KEY", async () => {
    const { root, store } = await specReviewProject();

    const result = await approve(root);

    expect(result).toMatchObject({ approved: "spec", checks: { test: ["npm", "test"] } });
    if (result.approved !== "spec") return;
    expect(result.checkpoint.ref).toBe(`${CHECKPOINT_REF_PREFIX}spec`);
    expect(git(root, "show", `${result.checkpoint.sha}:.harness/spec.md`)).toMatch(/^# Word counter/);
    expect(await store.readCursor()).toEqual({
      phase: "ANSWER_KEY",
      chunkId: null,
      approvedSha: result.checkpoint.sha,
      attempt: 0,
    });
    expect((await store.readLog()).slice(-2)).toMatchObject([
      { type: "checkpoint", sha: result.checkpoint.sha, ref: result.checkpoint.ref },
      { type: "transition", from: "SPEC_REVIEW", to: "ANSWER_KEY" },
    ]);
  });

  it("approves the plan: moves to GENERATE_CHUNK at the first chunk", async () => {
    const { root, store } = await specReviewProject();
    await store.writePlan(onePlan);
    await store.writeCursor({ ...(await store.readCursor()), phase: "PLAN_REVIEW" });

    const result = await approve(root);

    expect(result).toEqual({ approved: "plan", chunkCount: 1, firstChunk: onePlan.chunks[0] });
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "001" });
  });

  it("refuses an empty plan", async () => {
    const { root, store } = await specReviewProject();
    await store.writeCursor({ ...(await store.readCursor()), phase: "PLAN_REVIEW" });
    await expect(approve(root)).rejects.toThrow(/The plan has no chunks/);
  });

  it("refuses when nothing is waiting for approval, saying what to do instead", async () => {
    const root = await tempDir();
    await initHarness(root);

    const error = await approve(root).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StepwiseError);
    expect(String(error)).toContain(`Can't approve anything now: the session is at SPEC. ${nextStepHint("SPEC")}`);
  });
});

describe("moveTo", () => {
  it("writes the cursor, resets the attempt count and logs the transition", async () => {
    const root = await tempDir();
    await initHarness(root);
    const store = new HarnessStore(root);
    const cursor = { ...(await store.readCursor()), attempt: 2 };

    const next = await moveTo(store, cursor, "SPEC_REVIEW", { now: () => new Date("2026-01-02T03:04:05.000Z") });

    expect(next).toEqual({ ...cursor, phase: "SPEC_REVIEW", attempt: 0 });
    expect(await store.readCursor()).toEqual(next);
    expect((await store.readLog()).at(-1)).toEqual({
      ts: "2026-01-02T03:04:05.000Z",
      type: "transition",
      from: "SPEC",
      to: "SPEC_REVIEW",
      chunkId: null,
    });
  });
});

describe("requirePhase and nextStepHint", () => {
  it.each(PhaseSchema.options)("has a next step for %s", (phase) => {
    expect(nextStepHint(phase)).toMatch(/\.$/);
  });

  it("passes in an allowed phase", () => {
    expect(() =>
      requirePhase({ phase: "PLAN", chunkId: null, approvedSha: null, attempt: 0 }, ["PLAN"], "x"),
    ).not.toThrow();
  });
});
