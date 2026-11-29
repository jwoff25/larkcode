import { scriptedProvider } from "@stepwise/providers/testing";
import type { PlanChunk } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import { CheckWorktree } from "./checks.js";
import { type ChunkCodeEvent, chunkCodeOutputSchema, rewriteChunk } from "./chunk-code.js";
import { StepwiseError } from "./errors.js";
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
  it("sends an over-budget rewrite back, then gives up after the last round", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const worktree = new CheckWorktree(gitHelper, { checks: undefined, env: {} });
    const tooBig = JSON.stringify({ files: [{ path: "src/a.mjs", content: "x\n".repeat(20) }] });
    const chunker = scriptedProvider([tooBig, tooBig, tooBig]);
    const events: ChunkCodeEvent[] = [];

    const error = await rewriteChunk({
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

    expect(error).toBeInstanceOf(StepwiseError);
    expect(String(error)).toMatch(
      /Chunk 002 couldn't be rewritten to fit your changes after 3 attempts:\n.*20 lines, over its budget of 10/,
    );
    expect(events.map((e) => e.type)).toEqual([
      "chunk-rewriting",
      "chunk-rewrite-failed",
      "chunk-rewriting",
      "chunk-rewrite-failed",
      "chunk-rewriting",
      "chunk-rewrite-failed",
    ]);
    expect(chunker.requests[1]?.messages.at(-1)?.content).toMatch(/^That chunk didn't pass LarkCode's checks:/);
    expect(git(root, "status", "--porcelain")).toBe("");
  });
});
