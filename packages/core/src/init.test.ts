import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepwiseError } from "./errors.js";
import { GitHelper } from "./git.js";
import { initHarness } from "./init.js";
import { HarnessStore } from "./store.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function repoWithCommit(): Promise<string> {
  const root = await tempDir();
  const git = simpleGit(root);
  await git.init();
  await git.addConfig("user.name", "Test User");
  await git.addConfig("user.email", "test@example.com");
  await writeFile(join(root, "README.md"), "# demo\n");
  await git.add("README.md");
  await git.commit("first");
  return root;
}

describe("initHarness", () => {
  it("writes valid state files and takes the initial checkpoint", async () => {
    const root = await repoWithCommit();
    const headBefore = await new GitHelper(root).headSha();
    const result = await initHarness(root, { mode: "pro" });

    const store = new HarnessStore(root);
    expect(await store.readConfig()).toMatchObject({ mode: "pro", depth: "brief" });
    expect(await store.readPlan()).toEqual({ chunks: [] });
    expect(await store.readCursor()).toEqual({
      chunkId: null,
      phase: "SPEC",
      approvedSha: result.checkpoint.sha,
      attempt: 0,
    });
    expect(await store.readText("spec.md")).toMatch(/^# Spec/);
    expect(await store.readText("conventions.md")).toMatch(/^# Conventions/);
    expect((await store.readLog()).map((e) => e.type)).toEqual(["init", "transition", "checkpoint"]);
    expect(result.createdRepo).toBe(false);

    const git = new GitHelper(root);
    expect(await git.resolveRef("refs/stepwise/checkpoints/init")).toBe(result.checkpoint.sha);
    // The checkpoint sits on top of HEAD and contains .harness/, but HEAD and the index are untouched.
    const g = simpleGit(root);
    expect((await g.raw(["rev-parse", `${result.checkpoint.sha}^`])).trim()).toBe(headBefore);
    expect(await g.raw(["ls-tree", "-r", "--name-only", result.checkpoint.sha])).toMatch(/\.harness\/config\.json/);
    expect(await git.headSha()).toBe(headBefore);
    expect((await g.status()).staged).toEqual([]);
  });

  it("runs git init in a plain folder and checkpoints with no parent", async () => {
    const root = await tempDir();
    const result = await initHarness(root);
    expect(result.createdRepo).toBe(true);
    expect(result.config.mode).toBe("learn");
    expect(await new GitHelper(root).isRepo()).toBe(true);
    const parents = (await simpleGit(root).raw(["rev-list", "--parents", "-n", "1", result.checkpoint.sha])).trim();
    expect(parents).toBe(result.checkpoint.sha);
  });

  it("leaves ignored files out of the checkpoint", async () => {
    const root = await repoWithCommit();
    await writeFile(join(root, ".gitignore"), ".env\n");
    await writeFile(join(root, ".env"), "SECRET=1\n");
    const { checkpoint } = await initHarness(root);
    const files = await simpleGit(root).raw(["ls-tree", "-r", "--name-only", checkpoint.sha]);
    expect(files).toMatch(/\.gitignore/);
    expect(files).not.toMatch(/^\.env$/m);
  });

  it("refuses to overwrite an existing .harness/ unless forced", async () => {
    const root = await repoWithCommit();
    const first = await initHarness(root, { mode: "learn" });
    await expect(initHarness(root)).rejects.toBeInstanceOf(StepwiseError);

    const second = await initHarness(root, { mode: "custom", force: true });
    expect(await new HarnessStore(root).readConfig()).toMatchObject({ mode: "custom" });
    expect(second.checkpoint.sha).not.toBe(first.checkpoint.sha);
    const log = await readFile(join(root, ".harness", "log.jsonl"), "utf8");
    expect(log.trim().split("\n")).toHaveLength(3);
  });

  it("uses the injected clock for log timestamps", async () => {
    const root = await tempDir();
    await initHarness(root, { now: () => new Date("2026-01-02T03:04:05.000Z") });
    const log = await new HarnessStore(root).readLog();
    expect(log.every((e) => e.ts === "2026-01-02T03:04:05.000Z")).toBe(true);
  });

  it("works when git-affecting variables like GIT_EDITOR are set in the environment", async () => {
    vi.stubEnv("GIT_EDITOR", "true");
    const root = await repoWithCommit();
    const { checkpoint } = await initHarness(root);
    expect(await new GitHelper(root).resolveRef(checkpoint.ref)).toBe(checkpoint.sha);
  });

  it("removes a half-written .harness/ when the checkpoint fails", async () => {
    vi.spyOn(GitHelper.prototype, "checkpoint").mockRejectedValue(new Error("boom"));
    const root = await repoWithCommit();
    await expect(initHarness(root)).rejects.toThrow("boom");
    expect(await new HarnessStore(root).exists()).toBe(false);
  });
});
