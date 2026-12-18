import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { ANSWER_KEY_REF, ANSWER_KEY_STAGE_REF_PREFIX, type Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import type { PlannedChunk } from "./chunk-plan.js";
import { LarkCodeError } from "./errors.js";
import { initHarness } from "./init.js";
import { entryPointsToBuild, type PlanningEvent, planNote, planSession } from "./planning.js";
import { ResumeJournal } from "./resume-journal.js";
import { approve } from "./session.js";
import { writeSpec } from "./spec.js";
import { HarnessStore } from "./store.js";
import { git, specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const node = process.execPath;

/** Imports every module in src/, so a missing import fails the build. */
const BUILD_SCRIPT = `import { existsSync, readdirSync } from "node:fs";
if (existsSync("src")) for (const f of readdirSync("src")) await import(\`./src/\${f}\`);
`;

const SUM_V1 = "export const sum = (a, b) => a + b;\n";
const SUM_FINAL = `${SUM_V1}export const double = (a) => sum(a, a);\n`;
const MAIN = 'import { sum } from "./sum.mjs";\nexport const total = (xs) => xs.reduce(sum, 0);\n';
const TEST = `import { total } from "./src/main.mjs";
if (process.env.ANTHROPIC_API_KEY !== undefined) { console.error("API key leaked"); process.exit(2); }
if (total([1, 2, 3]) !== 6) { console.error("total is wrong"); process.exit(1); }
`;

const goodKey = {
  files: [
    { path: "src/sum.mjs", content: SUM_FINAL },
    { path: "src/main.mjs", content: MAIN },
    { path: "test.mjs", content: TEST },
  ],
};
const brokenKey = {
  ...goodKey,
  files: [{ path: "src/sum.mjs", content: SUM_FINAL.replace("a + b", "a - b") }, ...goodKey.files.slice(1)],
};

const planned = (id: string, files: string[], extra: Partial<PlannedChunk> = {}): PlannedChunk => ({
  id,
  title: `Chunk ${id}`,
  intent: "Adds a piece.",
  files,
  dependsOn: [],
  verify: "node test.mjs",
  boilerplate: false,
  intermediate: [],
  ...extra,
});

const goodPlan = {
  chunks: [
    planned("001", ["src/sum.mjs"], { intermediate: [{ path: "src/sum.mjs", content: SUM_V1 }] }),
    planned("002", ["src/main.mjs"], { dependsOn: ["001"] }),
    planned("003", ["src/sum.mjs", "test.mjs"], { dependsOn: ["002"] }),
  ],
};
/** Chunk 002 writes sum.mjs exactly as chunk 001 left it, so it changes nothing. */
const emptyChunkPlan = {
  chunks: [
    planned("001", ["src/sum.mjs"], { intermediate: [{ path: "src/sum.mjs", content: SUM_V1 }] }),
    planned("002", ["src/sum.mjs"], { dependsOn: ["001"], intermediate: [{ path: "src/sum.mjs", content: SUM_V1 }] }),
    planned("003", ["src/sum.mjs", "src/main.mjs", "test.mjs"], { dependsOn: ["002"] }),
  ],
};
/** main.mjs before the sum.mjs it imports: the project doesn't build after chunk 001. */
const misorderedPlan = { chunks: [planned("001", ["src/main.mjs"]), planned("002", ["src/sum.mjs", "test.mjs"])] };

/** A project at ANSWER_KEY: spec written with the given checks and approved. */
async function approvedProject(checks: Record<string, string[]>): Promise<{ root: string; store: HarnessStore }> {
  const root = await tempDir();
  const { config } = await initHarness(root);
  await new HarnessStore(root).writeConfig({ ...config, chunking: "answer-key" });
  await writeFile(join(root, "build.mjs"), BUILD_SCRIPT);
  const { provider } = scriptedProvider([JSON.stringify(specDraftFixture(checks))]);
  await writeSpec(root, { kind: "request", request: "sum numbers" }, { providerFor: () => provider });
  await approve(root);
  return { root, store: new HarnessStore(root) };
}

function models(plannerReplies: unknown[], chunkerReplies: unknown[]) {
  const planner = scriptedProvider(plannerReplies.map((r) => JSON.stringify(r)));
  const chunker = scriptedProvider(chunkerReplies.map((r) => JSON.stringify(r)));
  const providerFor = (role: Role) => (role === "planner" ? planner.provider : chunker.provider);
  return { planner, chunker, providerFor };
}

const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-secret" };
const fullChecks = { build: [node, "build.mjs"], test: [node, "test.mjs"] };

describe("planSession", () => {
  it("writes a checked answer key and a plan whose every chunk builds, fixing failures along the way", async () => {
    const { root, store } = await approvedProject(fullChecks);
    const statusBefore = git(root, "status", "--porcelain");
    const { planner, chunker, providerFor } = models([brokenKey, goodKey], [misorderedPlan, goodPlan]);
    const events: PlanningEvent[] = [];

    const result = await planSession(root, { providerFor, env, onProgress: (e) => events.push(e) });

    // The failed test went back to the planner, and the build failure after chunk 001 back to the chunker.
    expect(planner.requests[1]?.messages.at(-1)?.content).toMatch(
      /^Those files failed a check\.\nThe test command .* exited with code 1\..*total is wrong/s,
    );
    expect(chunker.requests[1]?.messages.at(-1)?.content).toMatch(/After chunk 001 the project doesn't build\./);
    expect(events.map((e) => e.type)).toEqual([
      "answer-key-writing",
      "answer-key-failed",
      "answer-key-writing",
      "answer-key-passed",
      "plan-writing",
      "plan-checking",
      "plan-failed",
      "plan-writing",
      "plan-checking",
      "plan-checking",
      "plan-checking",
    ]);

    expect(result.plan.chunks.map((c) => [c.id, c.files, c.estLines, c.status])).toEqual([
      ["001", ["src/sum.mjs"], 1, "pending"],
      ["002", ["src/main.mjs"], 2, "pending"],
      ["003", ["src/sum.mjs", "test.mjs"], 4, "pending"],
    ]);
    expect(await store.readPlan()).toEqual(result.plan);
    expect(await store.readAnswerKey()).toEqual(result.answerKey);
    expect(result.answerKey).toMatchObject({
      baseSha: (await store.readCursor()).approvedSha,
      files: ["src/sum.mjs", "src/main.mjs", "test.mjs"],
      checks: { build: "passed", test: "passed" },
    });
    expect(result.answerKey.stages.map((s) => [s.chunkId, s.changedLines, s.build])).toEqual([
      ["001", 1, "passed"],
      ["002", 2, "passed"],
      ["003", 4, "passed"],
    ]);

    // Refs: the answer key, and a chain of stages ending at the same tree.
    expect(git(root, "rev-parse", ANSWER_KEY_REF)).toBe(result.answerKey.sha);
    const stage = (id: string) => `${ANSWER_KEY_STAGE_REF_PREFIX}${id}`;
    expect(git(root, "rev-parse", `${stage("003")}^{tree}`)).toBe(git(root, "rev-parse", `${ANSWER_KEY_REF}^{tree}`));
    expect(git(root, "rev-parse", `${stage("002")}^`)).toBe(git(root, "rev-parse", stage("001")));
    expect(git(root, "show", `${stage("001")}:src/sum.mjs`)).toBe(SUM_V1.trimEnd());

    // Nothing reached the user's working tree, and the temporary worktree is gone.
    expect(git(root, "status", "--porcelain")).toBe(statusBefore);
    await expect(readFile(join(root, "src", "sum.mjs"))).rejects.toThrow();
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
    expect((await store.readCursor()).phase).toBe("PLAN_REVIEW");
    expect(
      (await store.readLog()).filter((e) => e.type === "transition").map((e) => e.type === "transition" && e.to),
    ).toEqual(["SPEC", "SPEC_REVIEW", "ANSWER_KEY", "PLAN", "PLAN_REVIEW"]);
  });

  it("picks up an interrupted answer key from the resume journal instead of starting over", async () => {
    const { root, store } = await approvedProject(fullChecks);
    const trigger = { type: "action", label: "Write the plan" } as const;
    const interrupted = new AbortController();
    const first = await ResumeJournal.open(root, { trigger, signal: interrupted.signal });
    const firstPlanner = scriptedProvider([JSON.stringify(brokenKey)]);
    // The second round is under way when the app is closed.
    const closing: ModelProvider = {
      ...firstPlanner.provider,
      generateText: async (request) => {
        if (firstPlanner.requests.length === 0) return firstPlanner.provider.generateText(request);
        interrupted.abort();
        throw new Error("aborted");
      },
    };
    await expect(
      planSession(root, {
        providerFor: () => first.provider(closing),
        env,
        signal: interrupted.signal,
        checkCache: first.checks,
      }),
    ).rejects.toThrow();
    await first.finish();
    expect((await store.readCursor()).phase).toBe("ANSWER_KEY");

    const second = await ResumeJournal.open(root, { trigger, signal: new AbortController().signal });
    const { planner, providerFor } = models([goodKey], [goodPlan]);
    const result = await planSession(root, {
      providerFor: (role) => second.provider(providerFor(role)),
      env,
      checkCache: second.checks,
    });
    await second.finish();

    // Round one (the reply and its failed checks) came from the journal; only round two went to the model.
    expect(second.reusedCount).toBe(2);
    expect(planner.requests).toHaveLength(1);
    expect(planner.requests[0]?.messages.at(-1)?.content).toMatch(/^Those files failed a check\..*total is wrong/s);
    expect(result.plan.chunks).toHaveLength(3);
    expect(await store.tryReadResumeJournal()).toBeUndefined();
  });

  it("keeps the answer key when planning fails, and plans from it on the next run", async () => {
    const { root, store } = await approvedProject(fullChecks);
    const first = models([goodKey], [emptyChunkPlan, emptyChunkPlan, emptyChunkPlan]);

    const error = await planSession(root, { providerFor: first.providerFor, env }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LarkCodeError);
    expect(String(error)).toMatch(
      /No plan passed LarkCode's checks after 3 attempts:\n {2}- Chunk 002 changes nothing/,
    );
    expect((await store.readCursor()).phase).toBe("PLAN");
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);

    const second = models([], [goodPlan]);
    const result = await planSession(root, { providerFor: second.providerFor, env });

    expect(second.chunker.requests[0]?.messages[0]?.content).toContain(
      `<file path="src/sum.mjs">\n${SUM_FINAL}\n</file>`,
    );
    expect(result.plan.chunks).toHaveLength(3);
    expect((await store.readCursor()).phase).toBe("PLAN_REVIEW");
  });

  it("keeps an answer key that keeps failing its checks, with a warning, and still writes the plan", async () => {
    const { root, store } = await approvedProject(fullChecks);
    const { planner, providerFor } = models([brokenKey, brokenKey, brokenKey], [goodPlan]);
    const events: PlanningEvent[] = [];

    const result = await planSession(root, { providerFor, env, onProgress: (e) => events.push(e) });

    expect(planner.requests).toHaveLength(3);
    expect(result.answerKey.checks).toEqual({ build: "passed", test: "failed" });
    expect(events).toContainEqual({
      type: "answer-key-unchecked",
      message: expect.stringMatching(
        /^The answer key still failed its checks \(The test command `.*` failed \(exit code 1\): total is wrong\)/,
      ),
    });
    expect(result.plan.chunks).toHaveLength(3);
    expect((await store.readCursor()).phase).toBe("PLAN_REVIEW");
  });

  it("doesn't retry checks that can't run, and writes the plan without them", async () => {
    const { root, store } = await approvedProject({ build: ["larkcode-no-such-program"], test: [node, "test.mjs"] });
    const { planner, chunker, providerFor } = models([goodKey], [goodPlan]);
    const events: PlanningEvent[] = [];

    const result = await planSession(root, { providerFor, env, onProgress: (e) => events.push(e) });

    // One answer key and one plan: a missing program isn't something new code can fix.
    expect(planner.requests).toHaveLength(1);
    expect(chunker.requests).toHaveLength(1);
    expect(result.answerKey.checks).toEqual({ build: "failed", test: "unchecked" });
    expect(result.answerKey.stages.map((s) => s.build)).toEqual(["failed", "unchecked", "unchecked"]);
    const warnings = events.filter((e) => e.type === "answer-key-unchecked" || e.type === "plan-unchecked");
    expect(warnings.map((e) => e.message)).toEqual([
      expect.stringMatching(/^LarkCode couldn't run the answer key's checks \(.*larkcode-no-such-program/),
      expect.stringMatching(/^LarkCode couldn't run the checks from "Chunk 001" on/),
    ]);
    expect((await store.readCursor()).phase).toBe("PLAN_REVIEW");
  });

  it("rewrites the plan from feedback at PLAN_REVIEW and replaces the stage refs", async () => {
    const { root, store } = await approvedProject(fullChecks);
    await planSession(root, { providerFor: models([goodKey], [goodPlan]).providerFor, env });
    const twoChunks = {
      chunks: [planned("001", ["src/sum.mjs"]), planned("002", ["src/main.mjs", "test.mjs"], { dependsOn: ["001"] })],
    };
    const { chunker, providerFor } = models([], [twoChunks]);

    const result = await planSession(root, { providerFor, env, feedback: "fewer chunks" });

    const prompt = chunker.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain('The current plan:\n{"chunks":[{"id":"001"');
    expect(prompt).toContain("Revise it to address this feedback from the user: fewer chunks");
    expect(result.plan.chunks.map((c) => c.id)).toEqual(["001", "002"]);
    expect(git(root, "for-each-ref", "--format=%(refname:lstrip=-1)", ANSWER_KEY_STAGE_REF_PREFIX)).toBe("001\n002");
    expect((await store.readCursor()).phase).toBe("PLAN_REVIEW");
  });

  it("writes a new plan from scratch at PLAN_REVIEW when asked for a fresh one", async () => {
    const { root } = await approvedProject(fullChecks);
    await planSession(root, { providerFor: models([goodKey], [goodPlan]).providerFor, env });
    const { chunker, providerFor } = models([], [goodPlan]);

    await planSession(root, { providerFor, env, feedback: "same scope, new plan", fresh: true });

    const prompt = chunker.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("Their instructions for it: same scope, new plan");
    expect(prompt).not.toContain("The current plan:");
  });

  it("marks checks skipped when the spec set no commands", async () => {
    const { root } = await approvedProject({});
    const { providerFor } = models([brokenKey], [misorderedPlan]);

    const result = await planSession(root, { providerFor, env });

    expect(result.answerKey.checks).toEqual({ build: "skipped", test: "skipped" });
    expect(result.answerKey.stages.map((s) => s.build)).toEqual(["skipped", "skipped"]);
  });

  it("refuses feedback before a plan exists", async () => {
    const { root } = await approvedProject(fullChecks);
    const { planner, providerFor } = models([], []);
    await expect(planSession(root, { providerFor, env, feedback: "x" })).rejects.toThrow(
      /There is no plan to give feedback on yet/,
    );
    expect(planner.requests).toEqual([]);
  });

  it("refuses at the wrong phase, and at PLAN_REVIEW without feedback", async () => {
    const root = await tempDir();
    await initHarness(root);
    const { providerFor } = models([], []);
    await expect(planSession(root, { providerFor, env })).rejects.toThrow(
      /Can't write a plan now: the session is at SPEC\./,
    );

    const project = await approvedProject(fullChecks);
    await planSession(project.root, { providerFor: models([goodKey], [goodPlan]).providerFor, env });
    await expect(planSession(project.root, { providerFor, env })).rejects.toThrow(
      /The plan is already written\. Pass --feedback/,
    );
  });
});

describe("entryPointsToBuild", () => {
  it("lists the files the scripts run that the base lacks and the answer key adds, as in a boilerplate package.json", () => {
    const packageJson = JSON.stringify({
      scripts: { dev: "tsx watch src/server.ts", seed: "tsx scripts/seed.ts", build: "tsc", start: "node src/old.ts" },
    });
    const snapshot = {
      paths: ["package.json", "src/old.ts"],
      files: [{ path: "package.json", content: packageJson }],
      omitted: [],
    };
    const answerKey = [
      { path: "src/server.ts", content: "listen();\n" },
      { path: "src/auth.ts", content: "export {};\n" },
    ];
    expect(entryPointsToBuild(snapshot, answerKey)).toEqual([
      { path: "src/server.ts", packageJson: "package.json", script: "dev", command: "tsx watch src/server.ts" },
    ]);
  });

  it("reads scripts from a package.json the answer key writes", () => {
    const snapshot = { paths: [], files: [], omitted: [] };
    const answerKey = [
      { path: "package.json", content: JSON.stringify({ bin: { lark: "cli.mjs" } }) },
      { path: "cli.mjs", content: "" },
    ];
    expect(entryPointsToBuild(snapshot, answerKey).map((e) => e.path)).toEqual(["cli.mjs"]);
  });
});

describe("planNote", () => {
  it("says how many chunks the work became and lists them, with at most eight titles", () => {
    expect(planNote([{ title: "Add the counter" }, { title: "Print the count" }])).toBe(
      "I've split the work into 2 chunks, each small enough to read and check on its own:\n1. Add the counter\n2. Print the count",
    );
    const many = Array.from({ length: 10 }, (_, i) => ({ title: `Chunk ${i + 1}` }));
    expect(planNote(many).split("\n").at(-1)).toBe("…and 2 more.");
  });
});
