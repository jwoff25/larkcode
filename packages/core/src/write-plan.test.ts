import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { CheckWorktree } from "./checks.js";
import type { PlannedChunk } from "./chunk-plan.js";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";
import { type PlanEvent, writePlan } from "./write-plan.js";

const tempDir = useTempDirs();
const node = process.execPath;
const budget = { targetMin: 1, targetMax: 4, boilerplateMax: 8 };

/** Six lines in two files, so one chunk is 6 lines (over 4) and two chunks are 3 each. */
const lines = (name: string) => `${[1, 2, 3].map((n) => `export const ${name}${n} = ${n};`).join("\n")}\n`;
const answerKey = [
  { path: "src/a.mjs", content: lines("a") },
  { path: "src/b.mjs", content: lines("b") },
];

const planned = (id: string, files: string[], extra: Partial<PlannedChunk> = {}): PlannedChunk => ({
  id,
  title: `Chunk ${id}`,
  intent: "Adds a piece.",
  files,
  dependsOn: [],
  verify: "node -e 1",
  boilerplate: false,
  intermediate: [],
  ...extra,
});

/** One chunk for both files: 6 lines, 2 over budget. */
const oneChunk = { chunks: [planned("001", ["src/a.mjs", "src/b.mjs"])] };
/** Chunk 002 writes a.mjs exactly as chunk 001 left it, so it changes nothing. */
const withEmptyChunk = {
  chunks: [
    planned("001", ["src/a.mjs"], { intermediate: [{ path: "src/a.mjs", content: "export const a1 = 1;\n" }] }),
    planned("002", ["src/a.mjs"], { intermediate: [{ path: "src/a.mjs", content: "export const a1 = 1;\n" }] }),
    planned("003", ["src/a.mjs", "src/b.mjs"]),
  ],
};
/** a.mjs, then b.mjs: within budget. */
const split = { chunks: [planned("001", ["src/a.mjs"]), planned("002", ["src/b.mjs"])] };

async function plan(replies: unknown[], checks?: { build: string[] }) {
  const root = await makeRepoWithCommit(await tempDir());
  const gitHelper = new GitHelper(root);
  const worktree = new CheckWorktree(gitHelper, { checks, env: { PATH: process.env.PATH ?? "" } });
  const chunker = scriptedProvider(replies.map((r) => JSON.stringify(r)));
  const events: PlanEvent[] = [];
  try {
    const result = await writePlan({
      chunker: chunker.provider,
      git: gitHelper,
      worktree,
      baseSha: git(root, "rev-parse", "HEAD"),
      input: { spec: "# Spec", project: "", answerKey, budget },
      onProgress: (e) => events.push(e),
    }).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
    return { result, events, chunker };
  } finally {
    await worktree.dispose();
  }
}

/** Builds only once src/a.mjs exists. */
const needsA = { build: [node, "-e", "require('fs').accessSync('src/a.mjs')"] };

describe("writePlan", () => {
  it("keeps the first attempt that builds, even with chunks over budget, and marks them", async () => {
    const { result, events, chunker } = await plan([oneChunk, split]);
    expect(result).not.toBeInstanceOf(Error);
    if (result instanceof Error) return;
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]).toMatchObject({ id: "001", estLines: 6, overBudget: 4 });
    expect(result.stages).toHaveLength(1);
    // No round is spent asking for a split.
    expect(chunker.requests).toHaveLength(1);
    expect(events).toEqual([
      { type: "plan-writing", round: 1 },
      {
        type: "plan-oversize",
        chunks: [expect.objectContaining({ id: "001", lines: 6, limit: 4 })],
        message: "Chunk 001 (6 lines, budget 4) is over the line budget, so it is bigger than usual.",
      },
    ]);
  });

  it("marks nothing when every chunk is within budget", async () => {
    const { result, events } = await plan([split]);
    expect(result).not.toBeInstanceOf(Error);
    if (result instanceof Error) return;
    expect(result.chunks.map((c) => [c.id, c.estLines, c.overBudget])).toEqual([
      ["001", 3, undefined],
      ["002", 3, undefined],
    ]);
    expect(events.map((e) => e.type)).toEqual(["plan-writing"]);
  });

  it("retries a plan that doesn't build, mentioning its sizes too, and keeps the next one that builds", async () => {
    // b.mjs alone and over budget: the build needs a.mjs, so this attempt is retried.
    const wrongOrder = {
      chunks: [
        planned("001", ["src/b.mjs"], { intermediate: [{ path: "src/b.mjs", content: `${lines("b")}${lines("c")}` }] }),
        planned("002", ["src/a.mjs", "src/b.mjs"]),
      ],
    };
    const { result, chunker } = await plan([wrongOrder, oneChunk], needsA);
    expect(result).not.toBeInstanceOf(Error);
    if (result instanceof Error) return;
    expect(result.chunks.map((c) => [c.id, c.overBudget])).toEqual([["001", 4]]);
    expect(result.stages[0]?.build).toBe("passed");
    const feedback = chunker.requests[1]?.messages.at(-1)?.content ?? "";
    expect(feedback).toContain("After chunk 001 the project doesn't build");
    expect(feedback).toContain("Chunk 001 changes 6 lines, over its budget of 4");
  });

  it("keeps the attempt that builds furthest when none builds all the way, with a warning", async () => {
    // Oversized, and fails at chunk 001: b.mjs comes before the a.mjs the build needs.
    const brokenAndBig = {
      chunks: [
        planned("001", ["src/b.mjs"], { intermediate: [{ path: "src/b.mjs", content: `${lines("b")}${lines("c")}` }] }),
        planned("002", ["src/a.mjs", "src/b.mjs"]),
      ],
    };
    // Needs a.mjs, and breaks as soon as b.mjs exists: `split` gets to chunk 002, the others stop at 001.
    const breaksOnB = {
      build: [
        node,
        "-e",
        "const fs = require('fs'); fs.accessSync('src/a.mjs'); if (fs.existsSync('src/b.mjs')) process.exit(1)",
      ],
    };
    const { result, events, chunker } = await plan([brokenAndBig, split, oneChunk], breaksOnB);

    expect(result).not.toBeInstanceOf(Error);
    if (result instanceof Error) return;
    expect(chunker.requests).toHaveLength(3);
    expect(result.chunks.map((c) => [c.id, c.files])).toEqual([
      ["001", ["src/a.mjs"]],
      ["002", ["src/b.mjs"]],
    ]);
    expect(result.stages.map((s) => s.build)).toEqual(["passed", "failed"]);
    expect(events.at(-1)).toEqual({
      type: "plan-unchecked",
      chunkId: "002",
      message: expect.stringMatching(
        /^After "Chunk 002" the project still didn't build \(The build command `.*` failed \(exit code 1\)\)\. The plan is written anyway/,
      ),
    });
    // Sizes aren't problems, but the chunker still hears about them when it retries.
    for (const e of events) if (e.type === "plan-failed") expect(e.issues.join()).not.toContain("over its budget");
    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("over its budget of 4");
  });

  it("still fails when every attempt has a chunk that changes nothing", async () => {
    const { result } = await plan([withEmptyChunk, withEmptyChunk, withEmptyChunk]);
    expect(result).toBeInstanceOf(LarkCodeError);
    expect(String(result)).toMatch(/after 3 attempts:\n {2}- Chunk 002 changes nothing/);
  });
});
