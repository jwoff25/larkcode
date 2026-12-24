import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { initHarness } from "./init.js";
import { projectStateDir, projectsDir } from "./state-dir.js";
import { HarnessStore } from "./store.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function repoWithCommit(): Promise<string> {
  return makeRepoWithCommit(await tempDir());
}

describe("initHarness", () => {
  it("writes the given models into config.json", async () => {
    const root = await repoWithCommit();
    const models = { planner: { provider: "ollama", model: "qwen3" } } as const;
    await initHarness(root, { mode: "pro", models });

    expect((await new HarnessStore(root).readConfig()).models).toEqual(models);
  });

  it("writes valid state files and takes the initial checkpoint", async () => {
    const root = await repoWithCommit();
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
    expect(result.checkpoint.ref).toBe("refs/larkcode/checkpoints/init");
  });

  it("checkpoints on top of HEAD without moving HEAD or touching the index", async () => {
    const root = await repoWithCommit();
    const headBefore = git(root, "rev-parse", "HEAD");
    const branchesBefore = git(root, "branch", "--list");
    const { checkpoint } = await initHarness(root);

    expect(await new GitHelper(root).resolveRef(checkpoint.ref)).toBe(checkpoint.sha);
    expect(git(root, "rev-parse", `${checkpoint.sha}^`)).toBe(headBefore);
    expect(git(root, "ls-tree", "-r", "--name-only", checkpoint.sha).split("\n")).toEqual(
      expect.arrayContaining([".harness/config.json", ".harness/cursor.json", ".harness/plan.json", "README.md"]),
    );
    expect(git(root, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(root, "diff", "--cached", "--name-only")).toBe("");
    expect(git(root, "branch", "--list")).toBe(branchesBefore);
  });

  it("logs the checkpoint that cursor.json points at", async () => {
    const root = await repoWithCommit();
    const { checkpoint } = await initHarness(root);
    const log = await new HarnessStore(root).readLog();
    expect(log.at(-1)).toMatchObject({ type: "checkpoint", sha: checkpoint.sha, ref: checkpoint.ref, chunkId: null });
  });

  it("runs git init in a plain folder and checkpoints with no parent", async () => {
    const root = await tempDir();
    const result = await initHarness(root);
    expect(result.createdRepo).toBe(true);
    expect(result.config.mode).toBe("learn");
    expect(await new GitHelper(root).isRepo()).toBe(true);
    expect(git(root, "rev-list", "--parents", "-n", "1", result.checkpoint.sha)).toBe(result.checkpoint.sha);
  });

  it("ignores env files in .gitignore, keeps LarkCode's state out of the project and puts it in the checkpoint", async () => {
    const root = await repoWithCommit();
    await writeFile(join(root, ".gitignore"), "dist/\n");
    await writeFile(join(root, ".env.local"), "SECRET=1\n");
    const result = await initHarness(root);

    expect(result.gitignore.status).toBe("updated");
    expect(result.gitignore.added).toEqual(expect.arrayContaining([".env", ".env.*"]));
    expect((await readdir(root)).sort()).toEqual([".env.local", ".git", ".gitignore", "README.md"]);
    expect(await readFile(join(root, ".gitignore"), "utf8")).toMatch(/^dist\/\n\n# Added by LarkCode/);
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("?? .gitignore");
    const files = git(root, "ls-tree", "-r", "--name-only", result.checkpoint.sha).split("\n");
    expect(files).toEqual(expect.arrayContaining([".gitignore", ".harness/config.json", ".harness/spec.md"]));
    expect(git(root, "show", `${result.checkpoint.sha}:.env.local`)).toBe("SECRET=<hidden>");

    // A forced re-init finds the rules already there.
    expect((await initHarness(root, { force: true })).gitignore.status).toBe("unchanged");
  });

  it("creates the project folder when it doesn't exist yet", async () => {
    const root = join(await tempDir(), "new", "project");
    const result = await initHarness(root);
    expect(result.harnessDir).toBe(projectStateDir(root));
    expect(await new HarnessStore(root).readConfig()).toMatchObject({ mode: "learn" });
  });

  it("leaves ignored files out of the checkpoint, except env files with their values hidden", async () => {
    const root = await repoWithCommit();
    await writeFile(join(root, ".gitignore"), ".env\nlocal.txt\n");
    await writeFile(join(root, ".env"), "SECRET=1\n");
    await writeFile(join(root, "local.txt"), "mine\n");
    const { checkpoint } = await initHarness(root);
    const files = git(root, "ls-tree", "-r", "--name-only", checkpoint.sha).split("\n");
    expect(files).toContain(".gitignore");
    expect(files).not.toContain("local.txt");
    expect(git(root, "show", `${checkpoint.sha}:.env`)).toBe("SECRET=<hidden>");
  });

  it("refuses to overwrite an existing session unless forced", async () => {
    const root = await repoWithCommit();
    const first = await initHarness(root, { mode: "learn" });
    await expect(initHarness(root)).rejects.toThrow(LarkCodeError);
    await expect(initHarness(root)).rejects.toThrow(/already set up.*--force/);

    const second = await initHarness(root, { mode: "custom", force: true });
    expect(await new HarnessStore(root).readConfig()).toMatchObject({ mode: "custom" });
    expect(second.checkpoint.sha).not.toBe(first.checkpoint.sha);
    const log = await readFile(join(projectStateDir(root), "log.jsonl"), "utf8");
    expect(log.trim().split("\n")).toHaveLength(3);
  });

  it("refuses, and leaves the file alone, when the state folder is a file", async () => {
    const root = await repoWithCommit();
    await mkdir(projectsDir(), { recursive: true });
    await writeFile(projectStateDir(root), "not a folder\n");
    await expect(initHarness(root, { force: true })).rejects.toThrow(/not a folder/);
    expect(await readFile(projectStateDir(root), "utf8")).toBe("not a folder\n");
  });

  it("uses the injected clock for log timestamps", async () => {
    const root = await tempDir();
    await initHarness(root, { now: () => new Date("2026-01-02T03:04:05.000Z") });
    const log = await new HarnessStore(root).readLog();
    expect(log.map((e) => e.ts)).toEqual(Array(3).fill("2026-01-02T03:04:05.000Z"));
  });

  it("works when git-affecting variables like GIT_EDITOR are set in the environment", async () => {
    vi.stubEnv("GIT_EDITOR", "true");
    const root = await repoWithCommit();
    const { checkpoint } = await initHarness(root);
    expect(await new GitHelper(root).resolveRef(checkpoint.ref)).toBe(checkpoint.sha);
  });

  it("removes a half-written state folder when the checkpoint fails", async () => {
    vi.spyOn(GitHelper.prototype, "checkpoint").mockRejectedValue(new Error("boom"));
    const root = await repoWithCommit();
    await expect(initHarness(root)).rejects.toThrow("boom");
    expect(await new HarnessStore(root).exists()).toBe(false);
  });

  it("stops when aborted", async () => {
    const root = await repoWithCommit();
    const controller = new AbortController();
    controller.abort();
    await expect(initHarness(root, { signal: controller.signal })).rejects.toThrow(/abort/i);
  });
});
