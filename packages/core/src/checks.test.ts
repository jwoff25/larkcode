import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Activity, withActivity } from "./activity.js";
import {
  type CheckOutcome,
  CheckWorktree,
  type CommandResult,
  compareWithBase,
  describeFailure,
  FailureLineCollector,
  failureLines,
  failureSummary,
  isDependencyManifest,
  isEnvironmentFailure,
  MAX_CHECK_OUTPUT_CHARS,
  MAX_FAILURE_LINES,
  newFailureLines,
  rememberingRuns,
  removeOrphanedFolders,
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
  it("runs the tests too as soon as the project has any", () => {
    expect(smokeSteps(["src/a.ts"])).toEqual(["build"]);
    expect(smokeSteps(["src/a.ts", "src/a.test.ts"])).toEqual(["build", "test"]);
    expect(smokeSteps(["src/test/java/AppTest.java"])).toEqual(["build", "test"]);
    expect(smokeSteps(["src/main.rs", "Cargo.toml"])).toEqual(["build", "test"]);
  });
});

describe("removeOrphanedFolders", () => {
  it("removes the check folders of processes that have ended, and nothing else", async () => {
    const dir = await tempDir();
    const { output } = await runCommand([node, "-e", "console.log(process.pid)"], opts(dir));
    const kept = [`larkcode-check-${process.pid}-Ab12Cd`, "larkcode-check-Xy34Zw", "someone-else"];
    for (const name of [...kept, `larkcode-check-${output.trim()}-Ef56Gh`]) await mkdir(join(dir, name));

    await removeOrphanedFolders(dir);

    expect((await readdir(dir)).sort()).toEqual([...kept].sort());
  });
});

describe("runCommand", () => {
  it("reports the exit code and interleaved output", async () => {
    const result = await runCommand(
      [node, "-e", "console.log('out'); console.error('err'); process.exit(3)"],
      opts(await tempDir()),
    );
    expect(result).toEqual({ exitCode: 3, timedOut: false, output: "out\nerr\n", failureLines: [] });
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

  /** A command that starts a server, which prints its URL, and then ends or waits. */
  const withServer = (end: string) => {
    const server =
      "const s = require('node:http').createServer((_, r) => r.end('up'));" +
      "s.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + s.address().port + '/'));";
    return [
      node,
      "-e",
      `const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(server)}], ` +
        "{ stdio: ['ignore', 'pipe', 'inherit'] });" +
        `child.stdout.on('data', (d) => { process.stdout.write(d); ${end} });`,
    ];
  };

  it.runIf(process.platform !== "win32")("stops a server the command left running", async () => {
    const result = await runCommand(withServer("setTimeout(() => process.exit(0), 100)"), opts(await tempDir()));
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    await expect(fetch(result.output.trim())).rejects.toThrow();
  });

  it("stops what the command started when it runs past its time limit", async () => {
    const result = await runCommand(withServer(""), { ...opts(await tempDir()), timeoutMs: 2_000 });
    expect(result).toMatchObject({ exitCode: null, timedOut: true });
    await expect(fetch(result.output.trim())).rejects.toThrow();
  });

  it("stops what the command started before it reports an abort", async () => {
    const dir = await tempDir();
    const controller = new AbortController();
    const save = "require('node:fs').writeFileSync('url.txt', d);";
    const running = runCommand(withServer(save), { ...opts(dir), signal: controller.signal });
    const aborted = expect(running).rejects.toMatchObject({ name: "AbortError" });
    const url = await vi.waitFor(async () => {
      const text = (await readFile(join(dir, "url.txt"), "utf8")).trim();
      expect(text).not.toBe("");
      return text;
    }, 10_000);
    controller.abort();
    await aborted;
    await expect(fetch(url)).rejects.toThrow();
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
      expect(describeFailure(outcome)).toMatch(/^The build command `.*` exited with code 1\.\nOutput:\n.*ENOENT/s);
      // Back to `good`, with deps still installed from the first run.
      expect((await worktree.run(good, ["build"])).ok).toBe(true);
    } finally {
      await worktree.dispose();
      await worktree.dispose();
    }
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("cleans up without failing while a tool it stopped is still writing", async () => {
    const { root, good } = await repoWithTwoCommits();
    const worktree = new CheckWorktree(new GitHelper(root), { checks, env: { PATH: process.env.PATH ?? "" } });
    const dir = await worktree.prepare(good);
    // A millisecond between files: as many as fit in a second take a slow computer too long to delete again.
    const script = `const fs = require("fs"); const end = Date.now() + 1000; console.log("writing");
      const pause = new Int32Array(new SharedArrayBuffer(4));
      for (let i = 0; Date.now() < end; i++) {
        try { fs.mkdirSync("out/" + (i % 50), { recursive: true }); fs.writeFileSync("out/" + (i % 50) + "/" + i, ""); } catch {}
        Atomics.wait(pause, 0, 0, 1);
      }`;
    const writer = spawn(node, ["-e", script], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
    const ended = once(writer, "exit");
    await once(writer.stdout, "data");

    await worktree.dispose();

    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
    await ended;
    await rm(dir, { recursive: true, force: true });
  });

  it("stops a command at a time limit, and goes on working once the limit is gone", async () => {
    const { root, good } = await repoWithTwoCommits();
    const worktree = new CheckWorktree(new GitHelper(root), { checks, env: { PATH: process.env.PATH ?? "" } });
    try {
      await worktree.prepare(good);
      worktree.limitTo(AbortSignal.timeout(200));
      await expect(worktree.runCommandAt(good, [node, "-e", "setTimeout(() => {}, 30_000)"])).rejects.toThrow(
        "aborted",
      );
      worktree.limitTo(undefined);
      expect((await worktree.run(good, ["build"])).ok).toBe(true);
    } finally {
      await worktree.dispose();
    }
  });

  it("keeps Python from trusting a compiled file of another version written in the same second", async () => {
    const { root, good } = await repoWithTwoCommits();
    const worktree = new CheckWorktree(new GitHelper(root), { checks, env: { PATH: process.env.PATH ?? "" } });
    try {
      const { output } = await worktree.runCommandAt(good, [
        node,
        "-e",
        "console.log('bytecode', process.env.PYTHONDONTWRITEBYTECODE)",
      ]);
      expect(output).toContain("bytecode 1");
    } finally {
      await worktree.dispose();
    }
  });

  it("reports each command as it starts and how it ended", async () => {
    const { root, good, bad } = await repoWithTwoCommits();
    const worktree = new CheckWorktree(new GitHelper(root), { checks, env: { PATH: process.env.PATH ?? "" } });
    const seen: Activity[] = [];
    try {
      await withActivity(
        (activity) => seen.push(activity),
        async () => {
          await worktree.run(good, ["build"]);
          await worktree.run(bad, ["build"]);
        },
      );
    } finally {
      await worktree.dispose();
    }

    const shown = (command: readonly string[]) => `\`${command.join(" ")}\``;
    expect(seen.map(({ message, done }) => ({ message: message.replace(/\d+s$/, "#s"), done }))).toEqual([
      { message: `Running ${shown(checks.setup)} (setup)...`, done: undefined },
      { message: `${shown(checks.setup)} passed in #s`, done: true },
      { message: `Running ${shown(checks.build)} (build)...`, done: undefined },
      { message: `${shown(checks.build)} passed in #s`, done: true },
      { message: `Running ${shown(checks.build)} (build)...`, done: undefined },
      { message: `${shown(checks.build)} failed (exit code 1) in #s`, done: true },
    ]);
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
    return { worktree, git: helper, v1, sameDeps, newPackage, setupRuns };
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

  it("can start setup ahead of the first run, which waits for it instead of running it again", async () => {
    const { worktree, v1, sameDeps, setupRuns } = await project();
    try {
      void worktree.runAhead(v1, []);
      expect((await worktree.run(sameDeps, ["setup", "build"])).ok).toBe(true);
      expect(await setupRuns()).toBe(1);
    } finally {
      await worktree.dispose();
    }
  });

  it("remembers what it found ahead for any part of the same steps, and is stopped by the first other run", async () => {
    const { worktree, git, v1, sameDeps } = await project();
    const remembering = rememberingRuns(worktree, git, v1);
    let runs = 0;
    const counted = (activity: Activity) => {
      if (activity.message.endsWith("(build)...")) runs += 1;
    };
    try {
      await withActivity(counted, async () => {
        await remembering.runAhead(v1, ["setup", "build", "test"]);
        expect(await remembering.run(v1, ["setup", "build"])).toEqual({
          ok: true,
          passed: ["setup", "build"],
          skipped: [],
        });
        expect(runs).toBe(1);
        const ahead = remembering.runAhead(v1, ["setup", "build"]);
        expect((await remembering.run(sameDeps, ["build"])).ok).toBe(true);
        await ahead;
      });
    } finally {
      await worktree.dispose();
    }
  });

  it("stops a slow check ahead, and runs it again when it is needed", async () => {
    const { git, v1 } = await project();
    const slow = { build: [node, "-e", "setTimeout(() => {}, 1500)"] };
    const worktree = new CheckWorktree(git, { checks: slow, env: { PATH: process.env.PATH ?? "" } });
    try {
      const ahead = worktree.runAhead(v1, ["build"]);
      expect(await worktree.run(v1, ["setup"])).toMatchObject({ ok: true });
      expect(await ahead).toBeUndefined();
      expect(await rememberingRuns(worktree, git, v1).run(v1, ["build"])).toMatchObject({ ok: true });
    } finally {
      await worktree.dispose();
    }
  });

  it("starts nothing ahead while another run uses the worktree", async () => {
    const { worktree, v1, sameDeps } = await project();
    try {
      const run = worktree.run(sameDeps, ["build"]);
      expect(await worktree.runAhead(v1, ["build"])).toBeUndefined();
      expect((await run).ok).toBe(true);
    } finally {
      await worktree.dispose();
    }
  });

  it("goes on when setup started ahead fails, and can be disposed of while it runs", async () => {
    const { worktree, v1 } = await project();
    void worktree.runAhead("0000000000000000000000000000000000000000", []);
    expect((await worktree.run(v1, ["build"])).ok).toBe(true);
    void worktree.runAhead(v1, []);
    await worktree.dispose();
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

const failed = (output: string, step: "build" | "test" = "test"): Extract<CheckOutcome, { ok: false }> => ({
  ok: false,
  step,
  command: ["pnpm", step],
  result: { exitCode: 1, timedOut: false, output, failureLines: failureLines(output) },
});

describe("failure lines", () => {
  it("picks out what failed in common test runners and compilers, without colour codes", () => {
    const output = [
      "@larkcode/core:test:  \u001b[31mFAIL\u001b[39m  src/a.test.ts > adds > sums two numbers",
      "@larkcode/core:test: AssertionError: expected 3 to be 4",
      "@larkcode/desktop:build: src/b.ts(3,5): error TS2304: Cannot find name 'x'.",
      "   × src/c.test.ts > waits (20012ms)",
      "--- FAIL: TestRooms (0.01s)",
      "E       assert 1 == 2",
      "error[E0308]: mismatched types",
      "thread 'walls::slides' panicked at src/walls.rs:40:9:",
      " Test Files  1 failed | 40 passed (41)",
      "Tasks:    12 successful, 16 total",
    ].join("\n");

    expect(failureLines(output)).toEqual([
      "@larkcode/core:test:  FAIL  src/a.test.ts > adds > sums two numbers",
      "@larkcode/core:test: AssertionError: expected 3 to be 4",
      "@larkcode/desktop:build: src/b.ts(3,5): error TS2304: Cannot find name 'x'.",
      "× src/c.test.ts > waits (20012ms)",
      "--- FAIL: TestRooms (0.01s)",
      "E       assert 1 == 2",
      "error[E0308]: mismatched types",
      "thread 'walls::slides' panicked at src/walls.rs:40:9:",
    ]);
  });

  it("finds lines split across pieces of streamed output, each once, up to the limit", () => {
    const collector = new FailureLineCollector();
    collector.add("ok\nFA");
    collector.add("IL src/a.test.ts\nFAIL src/a.test.ts\n");
    for (let i = 0; i < MAX_FAILURE_LINES + 5; i++) collector.add(`Error: number ${i}\n`);
    collector.add("FAIL unfinished");

    const lines = collector.result();
    expect(lines[0]).toBe("FAIL src/a.test.ts");
    expect(lines).toHaveLength(MAX_FAILURE_LINES);
  });

  it("are kept from the whole output, even after the output itself is cut to its end", async () => {
    const script = `console.log("FAIL src/early.test.ts > breaks"); console.log("x".repeat(${MAX_CHECK_OUTPUT_CHARS * 2})); process.exit(1)`;
    const result = await runCommand([node, "-e", script], opts(await tempDir()));

    expect(result.output).not.toContain("FAIL src/early.test.ts");
    expect(result.failureLines).toEqual(["FAIL src/early.test.ts > breaks"]);
    // The start is kept too, since tools often print the cause first.
    expect(result.head).toMatch(/^FAIL src\/early\.test\.ts > breaks\n/);
    const description = describeFailure({ ok: false, step: "test", command: ["npm", "test"], result });
    expect(description).toMatch(
      /^The test command `npm test` exited with code 1\.\nFailures earlier in the output:\nFAIL src\/early\.test\.ts > breaks\nOutput \(start\):\nFAIL src\/early\.test\.ts > breaks\nx+\n\[\.\.\.\]\nOutput \(end\):\nx+$/,
    );
  });

  it("that the base run also has don't count as new, whatever the durations", () => {
    const base: CommandResult = { exitCode: 1, timedOut: false, output: "× src/slow.test.ts > waits (20012ms)\n" };
    const chunk: CommandResult = {
      exitCode: 1,
      timedOut: false,
      output: "× src/slow.test.ts > waits (20480ms)\nFAIL src/new.test.ts > breaks\n",
    };

    expect(newFailureLines(chunk, base)).toEqual(["FAIL src/new.test.ts > breaks"]);
  });
});

describe("compareWithBase", () => {
  const base = { sha: "base", files: ["src/slow.ts", "src/slow.test.ts"] };
  const worktreeAnswering = (outcome: CheckOutcome) => {
    const runs: { sha: string; steps: readonly string[] }[] = [];
    return {
      runs,
      worktree: {
        run: async (sha: string, steps: readonly ("setup" | "build" | "test")[]) => {
          runs.push({ sha, steps });
          return outcome;
        },
        commandFor: () => undefined,
      },
    };
  };

  it("blames the chunk when the base passes, running the base only up to the failed step", async () => {
    const { worktree, runs } = worktreeAnswering({ ok: true, passed: ["build"], skipped: [] });

    expect(await compareWithBase(worktree, base, failed("FAIL a", "build"))).toEqual({ kind: "new" });
    expect(runs).toEqual([{ sha: "base", steps: ["setup", "build"] }]);
  });

  it("calls a failure pre-existing when the base fails the same step with the same failures", async () => {
    const { worktree } = worktreeAnswering(failed("FAIL src/slow.test.ts (20001ms)\nunrelated noise"));

    expect(await compareWithBase(worktree, base, failed("FAIL src/slow.test.ts (20950ms)"))).toEqual({
      kind: "pre-existing",
    });
  });

  it("names only the failures the chunk added when the base already failed", async () => {
    const { worktree } = worktreeAnswering(failed("FAIL src/slow.test.ts"));

    expect(await compareWithBase(worktree, base, failed("FAIL src/slow.test.ts\nFAIL src/new.test.ts"))).toEqual({
      kind: "added",
      lines: ["FAIL src/new.test.ts"],
    });
  });

  it("blames the chunk when the base has no tests, as its test command fails for want of any", async () => {
    const { worktree, runs } = worktreeAnswering(failed(""));

    expect(await compareWithBase(worktree, { sha: "base", files: ["src/a.ts"] }, failed(""))).toEqual({ kind: "new" });
    expect(runs).toEqual([]);
  });

  it("blames the chunk when the base fails an earlier step, since the two runs can't be compared", async () => {
    const { worktree } = worktreeAnswering(failed("error TS1: broken", "build"));

    expect(await compareWithBase(worktree, base, failed("FAIL src/a.test.ts"))).toEqual({ kind: "new" });
  });
});

describe("describeFailure", () => {
  it("lists only the chunk's new failures, and says the others were already there", () => {
    const outcome = failed("FAIL src/old.test.ts\nFAIL src/new.test.ts");

    expect(describeFailure(outcome, ["FAIL src/new.test.ts"])).toBe(
      "The test command `pnpm test` exited with code 1.\n" +
        "New failures (the others were already there before this chunk; leave them):\nFAIL src/new.test.ts\n" +
        "Output:\nFAIL src/old.test.ts\nFAIL src/new.test.ts",
    );
  });
});

describe("a test that fails by chance", () => {
  /** Runs the tests of a chunk that changes `changed`; they fail the first time, in old.test.mjs. */
  async function firstRunFails(changed: string) {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const baseSha = git(root, "rev-parse", "HEAD");
    const sha = await helper.commitFiles({ base: baseSha, files: [{ path: changed, content: "1\n" }], message: "x" });
    const marker = join(await tempDir(), "ran");
    const test =
      `const fs = require("fs"); if (!fs.existsSync(${JSON.stringify(marker)})) { ` +
      `fs.writeFileSync(${JSON.stringify(marker)}, ""); console.log("FAIL old.test.mjs > waits"); process.exit(1); }`;
    const worktree = new CheckWorktree(helper, {
      checks: { test: [process.execPath, "-e", test] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const notes: string[] = [];
    try {
      const outcome = await withActivity(
        (activity) => void (activity.isNote && notes.push(activity.message)),
        () => rememberingRuns(worktree, helper, baseSha).run(sha, ["build", "test"]),
      );
      return { outcome, notes };
    } finally {
      await worktree.dispose();
    }
  }

  it("runs again, and is only mentioned when it then passes", async () => {
    const { outcome, notes } = await firstRunFails("src/bench.mjs");

    expect(outcome.ok).toBe(true);
    expect(notes).toEqual([
      "A test failed once and passed when run again, so it depends on timing or on another test: FAIL old.test.mjs > waits",
    ]);
  });

  it("counts when it is in a test the chunk changed", async () => {
    expect((await firstRunFails("old.test.mjs")).outcome).toMatchObject({ ok: false, step: "test" });
  });
});
