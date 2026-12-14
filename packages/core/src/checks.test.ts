import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CheckOutcome,
  CheckWorktree,
  describeFailure,
  failureSummary,
  isDependencyManifest,
  isEnvironmentFailure,
  MAX_CHECK_OUTPUT_CHARS,
  runChecks,
  runCommand,
  scrubEnv,
  smokeSteps,
} from "./checks.js";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const node = process.execPath;
const opts = (cwd: string) => ({ cwd, env: { PATH: process.env.PATH }, timeoutMs: 30_000 });

describe("smokeSteps", () => {
  it("runs the tests too when a chunk changes a test file", () => {
    expect(smokeSteps(["src/a.ts"])).toEqual(["build"]);
    expect(smokeSteps(["src/a.ts", "src/a.test.ts"])).toEqual(["build", "test"]);
    expect(smokeSteps(["src/test/java/AppTest.java"])).toEqual(["build", "test"]);
  });
});

describe("runCommand", () => {
  it("reports the exit code and interleaved output", async () => {
    const result = await runCommand(
      [node, "-e", "console.log('out'); console.error('err'); process.exit(3)"],
      opts(await tempDir()),
    );
    expect(result).toEqual({ exitCode: 3, timedOut: false, output: "out\nerr\n" });
  });

  it("keeps only the end of long output", async () => {
    const script = `process.stdout.write("a".repeat(${MAX_CHECK_OUTPUT_CHARS}) + "END")`;
    const result = await runCommand([node, "-e", script], opts(await tempDir()));
    expect(result.output).toHaveLength(MAX_CHECK_OUTPUT_CHARS);
    expect(result.output.endsWith("END")).toBe(true);
  });

  it("kills a command that runs past its time limit", async () => {
    const result = await runCommand([node, "-e", "setInterval(() => {}, 1000)"], {
      ...opts(await tempDir()),
      timeoutMs: 200,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
  });

  it("throws a LarkCodeError naming a program that isn't installed", async () => {
    await expect(runCommand(["definitely-not-a-real-program-xyz"], opts(await tempDir()))).rejects.toThrow(
      LarkCodeError,
    );
    await expect(runCommand(["definitely-not-a-real-program-xyz"], opts(await tempDir()))).rejects.toThrow(
      /Could not run "definitely-not-a-real-program-xyz"/,
    );
  });

  it("leaves no timer running after a program that isn't installed, so the CLI exits at once", async () => {
    const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    const before = timers();
    await expect(
      runCommand(["definitely-not-a-real-program-xyz"], { ...opts(await tempDir()), timeoutMs: 600_000 }),
    ).rejects.toThrow(LarkCodeError);
    // At most as many as before: a timer left by earlier work (such as a retried folder removal on Windows) may end
    // meanwhile, but this call must not leave one of its own.
    expect(timers()).toBeLessThanOrEqual(before);
  });

  it("throws a LarkCodeError when the program exists but can't be started", async () => {
    const dir = await tempDir();
    await expect(runCommand([dir], opts(dir))).rejects.toThrow(LarkCodeError);
  });

  it.runIf(process.platform === "win32")("runs a .cmd shim by its bare name on Windows", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "shim.cmd"), "@echo off\r\necho shim %1\r\nexit /b 4\r\n");
    const result = await runCommand(["shim", "a b"], {
      ...opts(dir),
      env: { ...process.env, PATH: `${dir};${process.env.PATH}` },
    });
    expect(result.exitCode).toBe(4);
    expect(result.output).toContain("shim");
  });

  it("passes only the given environment", async () => {
    const result = await runCommand([node, "-e", "process.stdout.write(String(process.env.ONLY))"], {
      ...opts(await tempDir()),
      env: { ONLY: "yes" },
    });
    expect(result.output).toBe("yes");
  });
});

describe("scrubEnv", () => {
  it("drops credential-like variables and the named ones, keeping the rest", () => {
    const env = {
      PATH: "/bin",
      HOME: "/home/me",
      ANTHROPIC_API_KEY: "sk-ant",
      OPENAI_API_KEY: "sk",
      GITHUB_TOKEN: "ghp",
      DB_PASSWORD: "pw",
      GPG_PRIVATE_PATH: "/k",
      SESSION_COOKIE: "c",
      MY_LLM: "named",
      EMPTY: undefined,
    };
    expect(scrubEnv(env, ["MY_LLM"])).toEqual({ PATH: "/bin", HOME: "/home/me" });
  });
});

describe("CheckWorktree", () => {
  async function repoWithTwoCommits(): Promise<{ root: string; good: string; bad: string }> {
    const root = await makeRepoWithCommit(await tempDir());
    await writeFile(join(root, ".gitignore"), "deps/\n");
    git(root, "add", ".gitignore");
    git(root, "commit", "--quiet", "-m", "ignore");
    const helper = new GitHelper(root);
    const good = await helper.commitFiles({
      base: "HEAD",
      files: [{ path: "ok.txt", content: "ok" }],
      message: "good",
    });
    const bad = await helper.commitFiles({ base: "HEAD", files: [{ path: "nope.txt", content: "" }], message: "bad" });
    return { root, good, bad };
  }

  const checks = {
    setup: [node, "-e", "require('fs').mkdirSync('deps'); require('fs').writeFileSync('deps/installed', '')"],
    build: [node, "-e", "require('fs').accessSync('deps/installed'); require('fs').accessSync('ok.txt')"],
  };

  it("runs the steps in a temporary worktree, skips unset ones, and cleans up", async () => {
    const { root, good, bad } = await repoWithTwoCommits();
    const worktree = new CheckWorktree(new GitHelper(root), { checks, env: { PATH: process.env.PATH ?? "" } });
    try {
      expect(await worktree.run(good, ["setup", "build", "test"])).toEqual({
        ok: true,
        passed: ["setup", "build"],
        skipped: ["test"],
      });
      // Ignored files (installed dependencies) survive the switch; ok.txt doesn't exist in `bad`.
      const outcome = await worktree.run(bad, ["build"]);
      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.step).toBe("build");
      expect(describeFailure(outcome)).toMatch(
        /^The build command `.*` exited with code 1\. Output \(last part\):\n.*ENOENT/s,
      );
      // Back to `good`, with deps still installed from the first run.
      expect((await worktree.run(good, ["build"])).ok).toBe(true);
    } finally {
      await worktree.dispose();
      await worktree.dispose();
    }
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("removes the worktree from git's list when cancelled mid-command", async () => {
    const { root, good } = await repoWithTwoCommits();
    const controller = new AbortController();
    const slow = { setup: [node, "-e", "setInterval(() => {}, 1000)"] };
    const worktree = new CheckWorktree(new GitHelper(root, { signal: controller.signal }), {
      checks: slow,
      env: { PATH: process.env.PATH ?? "" },
      signal: controller.signal,
    });
    const running = worktree.run(good, ["setup"]);
    setTimeout(() => controller.abort(), 300);
    try {
      await expect(running).rejects.toThrow();
    } finally {
      await worktree.dispose();
    }
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("reports which commands are configured", () => {
    const worktree = new CheckWorktree(new GitHelper("."), { checks: { build: ["x"] }, env: {} });
    expect(worktree.hasCommand("build")).toBe(true);
    expect(worktree.hasCommand("test")).toBe(false);
    expect(new CheckWorktree(new GitHelper("."), { checks: undefined, env: {} }).hasCommand("build")).toBe(false);
  });
});

describe("isDependencyManifest", () => {
  it("recognises manifests and lock files at any depth, and nothing else", () => {
    for (const path of ["package.json", "server/package.json", "pnpm-lock.yaml", "requirements-dev.txt", "go.mod"])
      expect(isDependencyManifest(path)).toBe(true);
    for (const path of ["src/package.ts", "README.md", "server/src/index.ts", "tsconfig.json"])
      expect(isDependencyManifest(path)).toBe(false);
  });
});

describe("CheckWorktree setup", () => {
  /** Setup records each run in a log outside the worktree and writes deps/installed; build needs that file. */
  async function project() {
    const root = await makeRepoWithCommit(await tempDir());
    const log = join(await tempDir(), "setup.log");
    const helper = new GitHelper(root);
    const commit = (files: { path: string; content: string }[], base = "HEAD") =>
      helper.commitFiles({ base, files, message: "change" });
    // Installed dependencies are ignored, as node_modules is, so checkouts keep them.
    const v1 = await commit([
      { path: "package.json", content: '{"dependencies":{}}' },
      { path: ".gitignore", content: "deps/\n" },
    ]);
    const sameDeps = await commit([{ path: "src/a.js", content: "1" }], v1);
    const newPackage = await commit([{ path: "server/package.json", content: '{"dependencies":{"x":"1"}}' }], sameDeps);
    const checks = {
      setup: [
        node,
        "-e",
        `const fs=require('fs');fs.appendFileSync(${JSON.stringify(log)},'x');fs.mkdirSync('deps',{recursive:true});fs.writeFileSync('deps/installed','')`,
      ],
      build: [node, "-e", "require('fs').accessSync('deps/installed')"],
    };
    const worktree = new CheckWorktree(helper, { checks, env: { PATH: process.env.PATH ?? "" } });
    const setupRuns = async () => (await readFile(log, "utf8").catch(() => "")).length;
    return { worktree, v1, sameDeps, newPackage, setupRuns };
  }

  it("runs setup before the first build even when only the build was asked for", async () => {
    const { worktree, v1, setupRuns } = await project();
    try {
      expect(await worktree.run(v1, ["build"])).toEqual({ ok: true, passed: ["setup", "build"], skipped: [] });
      expect(await setupRuns()).toBe(1);
    } finally {
      await worktree.dispose();
    }
  });

  it("runs setup again only when the dependency manifests change", async () => {
    const { worktree, v1, sameDeps, newPackage, setupRuns } = await project();
    try {
      await worktree.run(v1, ["setup", "build"]);
      expect(await worktree.run(sameDeps, ["setup", "build"])).toEqual({
        ok: true,
        passed: ["setup", "build"],
        skipped: [],
      });
      expect(await setupRuns()).toBe(1);
      expect((await worktree.run(newPackage, ["build"])).ok).toBe(true);
      expect(await setupRuns()).toBe(2);
    } finally {
      await worktree.dispose();
    }
  });
});

describe("telling environment failures from broken code", () => {
  const failed = (output: string, exitCode = 1): Extract<CheckOutcome, { ok: false }> => ({
    ok: false,
    step: "build",
    command: ["pnpm", "build"],
    result: { exitCode, timedOut: false, output },
  });
  const PRISMA = `> debate-courtroom@ build /tmp/x
> pnpm -r build

Scope: 2 of 3 workspace projects
shared build$ tsc
shared build: Done
server build$ prisma generate && tsc
server build: sh: prisma: command not found
 WARN  Local package.json exists, but node_modules missing, did you mean to install?`;

  it("spots missing tools and uninstalled dependencies, but not compile errors", () => {
    expect(isEnvironmentFailure(failed(PRISMA))).toBe(true);
    expect(isEnvironmentFailure(failed("whatever", 127))).toBe(true);
    expect(isEnvironmentFailure(failed("'tsc' is not recognized as an internal or external command"))).toBe(true);
    expect(isEnvironmentFailure(failed("src/a.ts(3,1): error TS2304: Cannot find name 'x'."))).toBe(false);
  });

  it("sums a failure up in one line, from the error rather than the command echo", () => {
    expect(failureSummary(failed(PRISMA))).toBe(
      "The build command `pnpm build` failed (exit code 1): server build: sh: prisma: command not found",
    );
  });

  it("turns a program that can't start into a failed outcome", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const worktree = new CheckWorktree(new GitHelper(root), {
      checks: { build: ["larkcode-no-such-program"] },
      env: { PATH: process.env.PATH ?? "" },
    });
    try {
      const outcome = await runChecks(worktree, git(root, "rev-parse", "HEAD"), ["setup", "build"]);
      expect(outcome).toMatchObject({ ok: false, step: "build", result: { exitCode: 127 } });
      if (outcome.ok) return;
      expect(isEnvironmentFailure(outcome)).toBe(true);
    } finally {
      await worktree.dispose();
    }
  });
});
