import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { CheckWorktree } from "./checks.js";
import { type ChunkCodeEvent, chunkCodeOutputSchema, rewriteChunk } from "./chunk-code.js";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const chunk: PlanChunk = {
  id: "002",
  title: "Add a",
  intent: "The a module.",
  files: ["src/a.mjs"],
  estLines: 3,
  dependsOn: [],
  verify: "node a.mjs",
  status: "pending",
  attempts: [],
  boilerplate: false,
};

describe("chunkCodeOutputSchema", () => {
  it("accepts the chunk's own files and rejects any other", () => {
    const schema = chunkCodeOutputSchema(chunk.files);
    expect(schema.safeParse({ files: [{ path: "src/a.mjs", content: "x\n" }] }).success).toBe(true);
    const result = schema.safeParse({ files: [{ path: "src/b.mjs", content: "x\n" }] });
    expect(result.error?.issues[0]?.message).toBe("src/b.mjs isn't one of this chunk's files (src/a.mjs)");
  });
});

describe("rewriteChunk", () => {
  async function rewrite(sizes: number[], checks?: { build: string[] }) {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const worktree = new CheckWorktree(gitHelper, { checks, env: { PATH: process.env.PATH ?? "" } });
    const chunker = scriptedProvider(
      sizes.map((n) => JSON.stringify({ files: [{ path: "src/a.mjs", content: `${n}\n`.repeat(n) }] })),
    );
    const events: ChunkCodeEvent[] = [];
    try {
      const result = await rewriteChunk({
        chunker: chunker.provider,
        git: gitHelper,
        worktree,
        baseSha: git(root, "rev-parse", "HEAD"),
        input: {
          spec: "# Spec",
          conventions: "# Conventions",
          chunk,
          files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
          departures: "",
          budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
        },
        onProgress: (e) => events.push(e),
      }).catch((e: unknown) => e);
      return { root, result, events, chunker };
    } finally {
      await worktree.dispose();
    }
  }

  it("sends an over-budget rewrite back, then keeps the one closest to the budget", async () => {
    const { root, result, events, chunker } = await rewrite([20, 12, 15]);

    expect(typeof result).toBe("string");
    expect(git(root, "show", `${String(result)}:src/a.mjs`).split("\n")).toHaveLength(12);
    expect(events.map((e) => e.type)).toEqual([
      "chunk-rewriting",
      "chunk-building",
      "chunk-rewrite-failed",
      "chunk-rewriting",
      "chunk-building",
      "chunk-rewrite-failed",
      "chunk-rewriting",
      // 15 lines is further over than 12, so it isn't even built.
      "chunk-rewrite-failed",
      "chunk-oversize",
    ]);
    expect(events.at(-1)).toMatchObject({
      message: "Couldn't split chunk 002 (12 lines, budget 10) under the line budget, so it stays bigger than usual.",
    });
    expect(chunker.requests[1]?.messages.at(-1)?.content).toMatch(/^That chunk didn't pass LarkCode's checks:/);
    expect(chunker.requests[1]?.messages.at(-1)?.content).toMatch(/20 lines, over its budget of 10/);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("returns a rewrite within budget as soon as there is one", async () => {
    const { result, events } = await rewrite([20, 5]);
    expect(typeof result).toBe("string");
    expect(events.some((e) => e.type === "chunk-oversize")).toBe(false);
  });

  it("gives up when no rewrite builds, oversized or not", async () => {
    const { result } = await rewrite([20, 5, 12], { build: [process.execPath, "-e", "process.exit(1)"] });
    expect(result).toBeInstanceOf(LarkCodeError);
    expect(String(result)).toMatch(
      /Chunk 002 couldn't be rewritten to fit your changes after 3 attempts:\n {2}- After this chunk the project doesn't build/,
    );
  });
});
