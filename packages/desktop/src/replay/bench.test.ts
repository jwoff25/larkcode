import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HarnessStore, loggingCalls, runCommand } from "@larkcode/core";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { Role } from "@larkcode/schema";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { benchTasks, runBench, scoreFolder, scoreOf, setUpTask } from "./bench.js";
import { runExplainBench } from "./explain-bench.js";
import { runReviewBench } from "./review-bench.js";

const BENCH_DIR = fileURLToPath(new URL("../../../../bench", import.meta.url));
const MODELS = { chunker: { provider: "ollama" as const, model: "test" } };
const tasks = await benchTasks(BENCH_DIR);
/** What a task needs on the computer besides Node; a task whose program is missing is left out. */
const PROGRAMS: Readonly<Record<string, string[]>> = {
  "log-cli": ["python3", "--version"],
  "repeating-events": ["python3", "--version"],
  "free-rooms": ["go", "version"],
};
const canRun = (task: string) => PROGRAMS[task] === undefined || starts(PROGRAMS[task]);

// Go compiles its standard library the first time, which takes minutes on a slow computer: longer than a task's checks
// may run.
beforeAll(async () => {
  if (!canRun("free-rooms")) return;
  const cwd = join(BENCH_DIR, "free-rooms", "project");
  for (const command of ["test", "vet"]) await runCommand(["go", command, "./..."], { cwd, env, timeoutMs: 280_000 });
}, 600_000);

let configDir: string | undefined;
let dir: string;
beforeEach(async () => {
  configDir = process.env.LARKCODE_CONFIG_DIR;
  dir = await mkdtemp(join(tmpdir(), "larkcode-bench-test-"));
});
afterEach(async () => {
  process.env.LARKCODE_CONFIG_DIR = configDir;
  await rm(dir, { recursive: true, force: true });
});

function starts([program = "", ...args]: readonly string[]): boolean {
  try {
    execFileSync(program, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Without the variables Vitest and Node's test runner set, which would change how the hidden tests report. */
const env = { ...process.env, NODE_OPTIONS: undefined, NODE_TEST_CONTEXT: undefined };

describe("the tasks in bench/", () => {
  it.each(tasks)("%s: its hidden tests tell the project before the chunk from a finished one", async (task) => {
    if (!canRun(task)) return;
    const taskDir = join(BENCH_DIR, task);
    const project = join(dir, "project");
    await cp(join(taskDir, "project"), project, { recursive: true });
    const before = await scoreFolder(taskDir, project, env);
    await cp(join(taskDir, "solution"), project, { recursive: true });
    const after = await scoreFolder(taskDir, project, env);

    expect(before.failed).not.toEqual([]);
    expect(after.failed).toEqual([]);
    expect(after.total).toBeGreaterThanOrEqual(before.total);
  });
});

describe("setUpTask", () => {
  it.each(tasks)("%s: makes a project whose chunk is ready to be written", async (task) => {
    process.env.LARKCODE_CONFIG_DIR = join(dir, "config");
    const root = join(dir, task);
    await setUpTask(join(BENCH_DIR, task), root, MODELS);
    const store = new HarnessStore(root);
    const [plan, { checks }] = await Promise.all([store.readPlan(), store.readConfig()]);
    expect(plan.chunks).toHaveLength(1);
    // Or a chunk could never pass them.
    const check = async () => (await runCommand(checks?.test ?? [], { cwd: root, env, timeoutMs: 20_000 })).exitCode;
    if (!canRun(task)) return;
    expect(await check()).toBe(0);
    await cp(join(BENCH_DIR, task, "solution"), root, { recursive: true });
    expect(await check()).toBe(0);
  });
});

describe("runBench", () => {
  it("writes a task's chunk on its project and scores it, without showing the model the hidden tests", async () => {
    process.env.LARKCODE_CONFIG_DIR = join(dir, "config");
    const task = "notes-api";
    const files = ["src/store.mjs", "src/server.mjs"];
    const chunker = scriptedProvider(
      [
        {
          toolCalls: [
            ...(await Promise.all(
              files.map(async (path) => ({
                id: path,
                name: "write_file",
                input: { path, content: await readFile(join(BENCH_DIR, task, "solution", path), "utf8") },
              })),
            )),
            { id: "finish", name: "finish", input: {} },
          ],
          finishReason: "tool-calls" as const,
          usage: { inputTokens: 100, outputTokens: 10 },
        },
      ],
      { toolCalls: true },
    );
    const reviewer = scriptedProvider([JSON.stringify({ requirements: [], problems: [] })]);
    const [run] = await runBench({
      benchDir: BENCH_DIR,
      tasks: [task],
      rounds: 1,
      models: MODELS,
      starts: ["lean"],
      workDir: dir,
      env,
      providersFor: async (copy) => (role: Role) =>
        loggingCalls(role === "chunker" ? chunker.provider : reviewer.provider, role, copy),
    });

    expect(run?.result).toMatchObject({ ok: true, checks: "pass" });
    expect(run).toMatchObject({ task, round: 1, start: "lean", score: { failed: [] } });
    expect(run?.score?.passed).toBe(run?.score?.total);
    expect(JSON.stringify(chunker.requests)).not.toContain("hidden");
  });
});

describe("scoreOf", () => {
  it("counts the tests, and names the ones that failed", () => {
    const tap = "TAP version 13\n# Subtest: a\nok 1 - a\n  ---\n  ok 1 - inner\nnot ok 2 - b\n1..2\n";
    expect(scoreOf(tap)).toEqual({ passed: 1, total: 2, failed: ["b"] });
  });
});

/** Saves a chunk of csv-bug that only adds `src/note.mjs`, as `pnpm bench` saves its results. */
async function saveChunk(): Promise<void> {
  process.env.LARKCODE_CONFIG_DIR = join(dir, "config");
  const saved = join(dir, "results", "csv-bug-1-lean");
  const project = join(dir, "written");
  await setUpTask(join(BENCH_DIR, "csv-bug"), project, MODELS);
  await writeFile(join(project, "src", "note.mjs"), "export const NOTE = 1;\n");
  execFileSync("git", ["add", "."], { cwd: project });
  await mkdir(saved, { recursive: true });
  await writeFile(join(saved, "summary.json"), JSON.stringify({ task: "csv-bug" }));
  await writeFile(join(saved, "chunk.patch"), execFileSync("git", ["diff", "--cached"], { cwd: project }));
}

describe("runExplainBench", () => {
  it("explains a chunk written before in one answer and in several at once", async () => {
    await saveChunk();
    const range = { startLine: 1, endLine: 1 };
    const notes = { annotations: [{ file: "src/note.mjs", range, kind: "block", text: "A note." }] };
    const overview = {
      summary: "Adds a note.",
      unitTests: [],
      filePurposes: [{ file: "src/note.mjs", purpose: "Holds the note." }],
      folderPurposes: [],
      fileSummaries: [],
      whyNotes: [],
      next: null,
    };
    const explainer = scriptedProvider(
      [{ ...overview, ...notes }, overview, notes].map((reply) => JSON.stringify(reply)),
    );

    const runs = await runExplainBench({
      benchDir: BENCH_DIR,
      resultDirs: [join(dir, "results")],
      rounds: 1,
      models: { ...MODELS, explainer: MODELS.chunker },
      workDir: dir,
      providersFor: async (store) => (role: Role) => loggingCalls(explainer.provider, role, store),
    });

    expect(runs).toMatchObject([
      { chunk: "csv-bug-1-lean", round: 1, way: "whole", addedLines: 1, usage: { calls: 1 } },
      { chunk: "csv-bug-1-lean", round: 1, way: "parts", addedLines: 1, usage: { calls: 2 } },
    ]);
    for (const { explanation } of runs) expect(explanation).toMatchObject({ summary: "Adds a note." });
    expect(runs[1]?.explanation.annotations).toHaveLength(1);
  });
});

describe("runReviewBench", () => {
  it("reviews a chunk written before, and says how it does in its hidden tests", async () => {
    await saveChunk();
    const problem = { kind: "missing", file: "src/csv.mjs", quote: "", problem: "No fix.", evidence: "the request" };
    const reviewer = scriptedProvider([JSON.stringify({ requirements: [], problems: [problem] })]);

    const runs = await runReviewBench({
      benchDir: BENCH_DIR,
      resultDirs: [join(dir, "results")],
      rounds: 1,
      models: MODELS,
      workDir: dir,
      env,
      providersFor: async (store) => (role: Role) => loggingCalls(reviewer.provider, role, store),
    });

    expect(runs).toMatchObject([{ chunk: "csv-bug-1-lean", round: 1, usage: { calls: 1 } }]);
    expect(runs[0]?.issues).toEqual([expect.stringContaining("No fix.")]);
    expect(runs[0]?.score.failed).not.toEqual([]);
    expect(reviewer.requests[0]?.messages[0]?.content).toContain("export const NOTE = 1;");
  });
});
