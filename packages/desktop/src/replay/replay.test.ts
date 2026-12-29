import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore, initHarness, loggingCalls, projectStateDir } from "@larkcode/core";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { LogEvent, Role } from "@larkcode/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ReplayOptions, replayChunk, usageByRole } from "./replay.js";

const FILE = "index.html";
const BEFORE = "<h1>Hello</h1>\n";
const AFTER = "<h1>Hello, stage</h1>\n";
const SPEC = "# Page\n\n## Background\n\nA long story.\n";

let configDir: string | undefined;
let dirs: string[] = [];
beforeEach(() => {
  configDir = process.env.LARKCODE_CONFIG_DIR;
});
afterEach(async () => {
  process.env.LARKCODE_CONFIG_DIR = configDir;
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  dirs = [];
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-replay-test-"));
  dirs.push(dir);
  return dir;
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A project whose only chunk was written, and is in the user's files, with the options to write it again. */
async function writtenProject(): Promise<
  ReplayOptions & { requests: ReturnType<typeof scriptedProvider>["requests"] }
> {
  const [projectRoot, workDir] = await Promise.all([tempDir(), tempDir()]);
  git(projectRoot, "init", "--quiet");
  git(projectRoot, "config", "user.name", "Test");
  git(projectRoot, "config", "user.email", "test@example.com");
  await writeFile(join(projectRoot, FILE), BEFORE);
  git(projectRoot, "add", ".");
  git(projectRoot, "commit", "--quiet", "-m", "Start");
  const baseSha = git(projectRoot, "rev-parse", "HEAD");
  await initHarness(projectRoot);
  const store = new HarnessStore(projectRoot);
  const planChunk = {
    id: "001",
    title: "Greet the stage",
    intent: "Greets the stage.",
    files: [FILE],
    estLines: 1,
    dependsOn: [],
    verify: "Look.",
    status: "approved" as const,
    attempts: [],
    boilerplate: false,
  };
  await store.writeText("spec.md", SPEC);
  await store.writePlan({ chunks: [planChunk] });
  await store.writeAnswerKey({
    baseSha,
    sha: baseSha,
    files: [],
    checks: { build: "skipped", test: "skipped" },
    stages: [],
    chunking: "just-in-time",
  });
  await store.writeChunk({
    id: "001",
    baseSha,
    appliedSha: baseSha,
    source: "generated",
    changes: [{ file: FILE, patch: "-" }],
    summary: "Greets.",
    annotations: [],
    whyNotes: [],
    next: null,
    verify: "Look.",
  });
  await writeFile(join(projectRoot, FILE), "<h1>The user's own edit</h1>\n");

  const steps = (n: number) => ({
    toolCalls: [
      { id: `write-${n}`, name: "write_file", input: { path: FILE, content: AFTER } },
      { id: `finish-${n}`, name: "finish", input: {} },
    ],
    finishReason: "tool-calls" as const,
    usage: { inputTokens: 1_000 * n, cacheReadTokens: 100, outputTokens: 10 },
  });
  const chunker = scriptedProvider([steps(1), steps(2)], { toolCalls: true });
  // The lean way's review also goes through the requirements.
  const reviewers = {
    full: scriptedProvider([JSON.stringify({ problems: [] })]),
    lean: scriptedProvider([JSON.stringify({ requirements: [], problems: [] })]),
  };
  const stateDir = projectStateDir(projectRoot);
  process.env.LARKCODE_CONFIG_DIR = join(workDir, "config");
  return {
    projectRoot,
    stateDir,
    chunk: "Greet the stage",
    starts: ["full", "lean"],
    workDir,
    env: process.env,
    providersFor: async (copy) => {
      const start = copy.projectRoot.startsWith(join(workDir, "lean")) ? "lean" : "full";
      return (role: Role) =>
        loggingCalls(role === "chunker" ? chunker.provider : reviewers[start].provider, role, copy);
    },
    requests: chunker.requests,
  };
}

describe("replayChunk", () => {
  it("gives the copy another design when asked, and only the copy", async () => {
    const { requests, ...options } = await writtenProject();

    await replayChunk({ ...options, starts: ["full"], spec: "# Page\n\nAnother design.\n" });

    expect(JSON.stringify(requests[0]?.messages)).toContain("Another design.");
    expect(await readFile(join(options.stateDir, "spec.md"), "utf8")).toBe(SPEC);
  });

  it("writes the chunk both ways from the files it was first written on, and leaves the project as it was", async () => {
    const { requests, ...options } = await writtenProject();
    const before = await readdir(options.stateDir);

    const { chunk, runs } = await replayChunk(options);

    expect(chunk.title).toBe("Greet the stage");
    expect(runs.map((run) => run.start)).toEqual(["full", "lean"]);
    for (const { result } of runs) {
      expect(result).toMatchObject({ ok: true, checks: "pass", files: [{ path: FILE, content: AFTER }] });
      expect(result.ok && result.patch).toContain("-<h1>Hello</h1>\n+<h1>Hello, stage</h1>");
    }
    expect(runs.map((run) => run.usage.chunker?.inputTokens)).toEqual([1_000, 2_000]);
    const [full, lean] = requests.map((request) => request.messages[0]?.content);
    expect(full).toContain("A long story.");
    expect(lean).not.toContain("A long story.");
    expect(await readFile(join(options.projectRoot, FILE), "utf8")).toBe("<h1>The user's own edit</h1>\n");
    expect(await readdir(options.stateDir)).toEqual(before);
  });

  it("copies a project with a file the user deleted but hasn't committed", async () => {
    const { requests: _, ...options } = await writtenProject();
    await rm(join(options.projectRoot, FILE));
    const { runs } = await replayChunk(options);
    expect(runs.map((run) => run.result.ok)).toEqual([true, true]);
  });

  it("goes on with the other way when one fails", async () => {
    const { requests: _, ...options } = await writtenProject();
    const { providersFor } = options;
    let copies = 0;
    const failing = scriptedProvider([], { toolCalls: true }).provider;
    const { runs } = await replayChunk({
      ...options,
      providersFor: async (store) => (++copies === 1 ? () => failing : providersFor(store)),
    });
    expect(runs[0]?.result).toMatchObject({ ok: false });
    expect(runs[1]?.result).toMatchObject({ ok: true });
  });

  it("refuses to keep the copies' state in the user's own LarkCode folder", async () => {
    const { requests: _, ...options } = await writtenProject();
    process.env.LARKCODE_CONFIG_DIR = configDir;
    await expect(replayChunk(options)).rejects.toThrow("Set LARKCODE_CONFIG_DIR");
  });

  it("names the plan's chunks when it doesn't know the one asked for", async () => {
    const { requests: _, ...options } = await writtenProject();
    await expect(replayChunk({ ...options, chunk: "Nope" })).rejects.toThrow("001 Greet the stage");
  });
});

describe("usageByRole", () => {
  it("adds up each role's calls, with the requests stopped at the thinking limit apart", () => {
    const call = (extra: Partial<Extract<LogEvent, { type: "model-call" }>>): LogEvent => ({
      ts: "2026-01-01T00:00:00.000Z",
      type: "model-call",
      role: "chunker",
      name: "tools",
      ms: 1,
      outcome: "ok",
      ...extra,
    });
    const log = [
      call({ inputTokens: 100, cacheReadTokens: 80, outputTokens: 5 }),
      call({ promptTokens: 50, stoppedInputTokens: 40 }),
      call({ role: "planner", inputTokens: 7 }),
    ];
    expect(usageByRole(log)).toEqual({
      chunker: {
        calls: 2,
        inputTokens: 150,
        cachedInputTokens: 80,
        outputTokens: 5,
        stoppedCalls: 1,
        stoppedInputTokens: 40,
      },
      planner: {
        calls: 1,
        inputTokens: 7,
        cachedInputTokens: 0,
        outputTokens: 0,
        stoppedCalls: 0,
        stoppedInputTokens: 0,
      },
    });
  });
});
