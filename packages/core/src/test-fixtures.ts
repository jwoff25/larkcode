import { cp, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider, TextRequest } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanItem, QuizMode, Role } from "@larkcode/schema";
import { afterAll } from "vitest";
import type { PlannedChunk } from "./chunk-plan.js";
import { type NextChunkOptions, nextChunk, type PresentedChunk } from "./delivery.js";
import { initHarness } from "./init.js";
import type { LldDesign, OutlinedChunk } from "./outline-plan.js";
import type { TextStyle } from "./page-audit.js";
import { planSession } from "./planning.js";
import { approve } from "./session.js";
import { writeSpec } from "./spec.js";
import { HarnessStore } from "./store.js";
import { makeRepoWithCommit, specDraftFixture } from "./test-utils.js";

/** The fixture projects this test file has built, by what they were built from, each in a temporary folder of its own. */
const templates = new Map<string, Promise<string>>();

afterAll(async () => {
  for (const building of templates.values()) {
    const dir = await building.catch(() => undefined);
    if (dir === undefined) continue;
    await rm(new HarnessStore(dir).dir, { recursive: true, force: true, maxRetries: 5 });
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  templates.clear();
});

/**
 * Fills the empty folder `dir` with the project `build` makes, state folder included. `build` starts dozens of git
 * processes, so it runs once per test file for each `key`, and every project after that is a copy.
 */
async function copyOfProject(
  dir: string,
  key: string,
  build: (dir: string) => Promise<void>,
): Promise<{ root: string; store: HarnessStore }> {
  let template = templates.get(key);
  if (!template) {
    template = (async () => {
      const built = await realpath(await mkdtemp(join(tmpdir(), "larkcode-template-")));
      await build(built);
      return built;
    })();
    templates.set(key, template);
  }
  const from = await template;
  const store = new HarnessStore(dir);
  // With their times, so that git trusts the copied index as much as it did the original.
  await cp(from, dir, { recursive: true, preserveTimestamps: true });
  await cp(new HarnessStore(from).dir, store.dir, { recursive: true, preserveTimestamps: true });
  // The record names the project's folder.
  await store.writeProjectRecord();
  return { root: dir, store };
}

/** Imports every module in src/, so a missing import fails the build. */
export const BUILD_SCRIPT = `import { existsSync, readdirSync } from "node:fs";
if (existsSync("src")) for (const f of readdirSync("src")) await import(\`./src/\${f}\`);
`;

export const SUM_V1 = "export const sum = (a, b) => a + b;\n";
export const SUM_FINAL = `${SUM_V1}export const double = (a) => sum(a, a);\n`;
export const MAIN = 'import { sum } from "./sum.mjs";\nexport const total = (xs) => xs.reduce(sum, 0);\n';
export const TEST = 'import { total } from "./src/main.mjs";\nif (total([1, 2, 3]) !== 6) process.exit(1);\n';

/** The answer key the fixture project is planned from. */
export const ANSWER_KEY_FILES = { "src/sum.mjs": SUM_FINAL, "src/main.mjs": MAIN, "test.mjs": TEST };

/** A chunk as the chunker plans it, with defaults for everything but its id and files. */
export const planned = (id: string, files: string[], extra: Partial<PlannedChunk> = {}): PlannedChunk => ({
  id,
  title: `Chunk ${id}`,
  intent: `Adds piece ${id}.`,
  files,
  dependsOn: [],
  verify: "node test.mjs",
  boilerplate: false,
  intermediate: [],
  ...extra,
});

/** Three chunks: sum.mjs's first version, main.mjs, then the rest of sum.mjs with the test. */
const PLAN = {
  chunks: [
    planned("001", ["src/sum.mjs"], { intermediate: [{ path: "src/sum.mjs", content: SUM_V1 }] }),
    planned("002", ["src/main.mjs"], { dependsOn: ["001"] }),
    planned("003", ["src/sum.mjs", "test.mjs"], { dependsOn: ["002"] }),
  ],
};

/** Check commands that run the fixture's build script and test with the current `node`. */
export const CHECKS = { build: [process.execPath, "build.mjs"], test: [process.execPath, "test.mjs"] };

/**
 * A repository with one commit whose plan is approved: the session is at GENERATE_CHUNK for chunk 001. By default the
 * answer key is `ANSWER_KEY_FILES` in three chunks; `setup` swaps in another answer key and plan. Quizzes are off
 * unless `quizMode` turns them on. `dir` must be an empty temporary folder.
 */
export async function deliveringProject(
  dir: string,
  setup: { answerKey: Record<string, string>; plan: { chunks: PlannedChunk[] } } = {
    answerKey: ANSWER_KEY_FILES,
    plan: PLAN,
  },
  quizMode: QuizMode = "off",
): Promise<{ root: string; store: HarnessStore }> {
  const key = JSON.stringify(["answer-key", setup, quizMode]);
  return copyOfProject(dir, key, (root) => buildDeliveringProject(root, setup, quizMode));
}

async function buildDeliveringProject(
  dir: string,
  setup: { answerKey: Record<string, string>; plan: { chunks: PlannedChunk[] } },
  quizMode: QuizMode,
): Promise<void> {
  await makeRepoWithCommit(dir);
  const { config } = await initHarness(dir);
  const store = new HarnessStore(dir);
  // These fixtures cut a fixed answer key into stages; just-in-time plans have their own tests.
  await store.writeConfig({ ...config, quiz: { ...config.quiz, mode: quizMode }, chunking: "answer-key" });
  await writeFile(join(dir, "build.mjs"), BUILD_SCRIPT);
  const spec = scriptedProvider([JSON.stringify(specDraftFixture(CHECKS))]);
  await writeSpec(dir, { kind: "request", request: "sum numbers" }, { providerFor: () => spec.provider });
  await approve(dir);
  const planner = scriptedProvider([
    JSON.stringify({ files: Object.entries(setup.answerKey).map(([path, content]) => ({ path, content })) }),
  ]);
  const chunker = scriptedProvider([JSON.stringify(setup.plan)]);
  await planSession(dir, {
    providerFor: (role) => (role === "planner" ? planner.provider : chunker.provider),
    env: process.env,
  });
  await approve(dir);
}

/** One item of a just-in-time plan entry. */
export const item = (name: string, file: string, extra: Partial<PlanItem> = {}): PlanItem => ({
  kind: "function",
  name,
  file,
  action: "add",
  detail: `Adds ${name}.`,
  ...extra,
});

/** A chunk of a just-in-time outline, with defaults for everything but its id, files and items. */
export const outlined = (
  id: string,
  files: string[],
  items: PlanItem[],
  extra: Partial<OutlinedChunk> = {},
): OutlinedChunk => ({
  id,
  title: `Chunk ${id}`,
  intent: `Adds piece ${id}.`,
  files,
  dependsOn: [],
  verify: "node test.mjs",
  boilerplate: false,
  estLines: 2,
  items,
  ...extra,
});

/** A Low Level Design with its architecture and one flow, and no code. */
export const LLD_DESIGN: LldDesign = {
  overview: "`sum` adds numbers; `total` reads them from the command line and prints the sum.",
  fileStructure: "src/\n  sum.mjs  adds numbers\n  main.mjs  the command\ntest.mjs  checks total",
  diagrams: [
    {
      kind: "architecture",
      title: "Parts",
      caption: "The command calls sum.",
      mermaid: 'flowchart TD\n  main["main.mjs"] -->|numbers| sum["sum.mjs"]',
    },
    {
      kind: "sequence",
      title: "Summing",
      caption: "The user runs the command.",
      mermaid: "sequenceDiagram\n  actor User\n  User->>main: 1 2\n  main-->>User: 3",
    },
  ],
  dataSchemas: "Numbers in, one number out; nothing is stored.",
};

/** A just-in-time outline: the LLD, then two chunks: sum.mjs, then main.mjs that uses it with the test. */
export const OUTLINE = {
  design: LLD_DESIGN,
  chunks: [
    outlined("001", ["src/sum.mjs"], [item("sum", "src/sum.mjs")]),
    outlined(
      "002",
      ["src/main.mjs", "test.mjs"],
      [item("total", "src/main.mjs"), item("total adds numbers", "test.mjs", { kind: "test" })],
      { dependsOn: ["001"] },
    ),
  ],
};

/** A chunker reply with these files, for a chunk of a just-in-time plan. */
export const filesReply = (files: Record<string, string>) => ({
  files: Object.entries(files).map(([path, content]) => ({ path, content })),
});

/**
 * A repository with one commit whose just-in-time plan (`OUTLINE` by default) is approved: the session is at
 * GENERATE_CHUNK for chunk 001. Quizzes are off. `dir` must be an empty temporary folder.
 */
export async function justInTimeProject(
  dir: string,
  outline: { design: LldDesign; chunks: OutlinedChunk[] } = OUTLINE,
): Promise<{ root: string; store: HarnessStore }> {
  return copyOfProject(dir, JSON.stringify(["just-in-time", outline]), (root) => buildJustInTimeProject(root, outline));
}

async function buildJustInTimeProject(
  dir: string,
  outline: { design: LldDesign; chunks: OutlinedChunk[] },
): Promise<void> {
  await makeRepoWithCommit(dir);
  const { config } = await initHarness(dir);
  const store = new HarnessStore(dir);
  await store.writeConfig({ ...config, quiz: { ...config.quiz, mode: "off" } });
  await writeFile(join(dir, "build.mjs"), BUILD_SCRIPT);
  const spec = scriptedProvider([JSON.stringify(specDraftFixture(CHECKS))]);
  await writeSpec(dir, { kind: "request", request: "sum numbers" }, { providerFor: () => spec.provider });
  await approve(dir);
  const chunker = scriptedProvider([JSON.stringify(outline)]);
  await planSession(dir, { providerFor: () => chunker.provider, env: process.env });
  await approve(dir);
}

/**
 * An explainer reply with one annotation on `file` ending at `endLine`, what `file` and its folder are for, and a
 * `next` exactly when `hasNext`.
 */
export function explanationReply(file: string, endLine: number, hasNext: boolean): string {
  return JSON.stringify({
    summary: `Adds code to ${file}.`,
    annotations: [{ file, range: { startLine: 1, endLine }, kind: "block", text: "What this does." }],
    whyNotes: [{ decision: "Plain functions", alternative: "A class", reason: "Nothing to hold state for." }],
    unitTests: [],
    filePurposes: [{ file, purpose: `What ${file} is for.` }],
    folderPurposes: [{ folder: file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".", purpose: "The code." }],
    // The fixtures' chunks change these files, and core drops summaries of files a chunk didn't change.
    fileSummaries: [...new Set([file, "src/sum.mjs", "src/main.mjs", "test.mjs", "package.json"])].map((path) => ({
      file: path,
      summary: `This file holds ${path}. It has ${endLine} lines.`,
      before: null,
    })),
    next: hasNext ? { summary: "More code.", connectsVia: "the exports" } : null,
  });
}

/** Explainer replies for the three chunks, in order. */
export const EXPLANATIONS = [
  explanationReply("src/sum.mjs", 1, true),
  explanationReply("src/main.mjs", 2, true),
  explanationReply("src/sum.mjs", 2, false),
];

/** Scripted explainer and chunker providers, and a `providerFor` that hands them out by role. */
export function deliveryModels(
  explainerReplies: string[],
  chunkerReplies: unknown[] = [],
): {
  explainer: ReturnType<typeof scriptedProvider>;
  chunker: ReturnType<typeof scriptedProvider>;
  providerFor: (role: Role) => ModelProvider;
} {
  const explainer = scriptedProvider(explainerReplies);
  const chunker = scriptedProvider(chunkerReplies.map((r) => JSON.stringify(r)));
  const chunkerProvider = passingLogicReviews(diagnosingFixes(skippingExplore(chunker.provider)));
  return {
    explainer,
    chunker,
    providerFor: (role) => (role === "explainer" ? explainer.provider : chunkerProvider),
  };
}

/**
 * `provider`, answering every request to explore the project (see `ProjectExplorer`) with no tools, without using up
 * or recording a scripted reply, so tests of re-plans and alternatives script only the answers they check.
 */
export function skippingExplore(provider: ModelProvider): ModelProvider {
  return {
    ...provider,
    generateText: (request) =>
      request.json?.name === "explore"
        ? Promise.resolve({ text: '{"tools":[]}', usage: {}, finishReason: "stop", warnings: [] })
        : provider.generateText(request),
  };
}

/**
 * `provider`, answering every logic review (see `logic-review.ts`) with no problems, without using up or recording a
 * scripted reply, so delivery tests script only the chunks they check.
 */
export function passingLogicReviews(provider: ModelProvider): ModelProvider {
  return {
    ...provider,
    generateText: (request) =>
      request.json?.name === "logic_review"
        ? Promise.resolve({ text: logicReply(request, []), usage: {}, finishReason: "stop", warnings: [] })
        : provider.generateText(request),
  };
}

/** A logic reviewer's reply to `request`, which finds `problems`; a thorough review's reply lists requirements too. */
export function logicReply(request: TextRequest, problems: readonly unknown[]): string {
  const isThorough = request.messages.some(({ content }) => content.includes('"requirements":'));
  return JSON.stringify({ ...(isThorough ? { requirements: [] } : {}), problems });
}

/** `nextChunk`, for tests that expect a chunk to be presented: fails when the session reached DONE instead. */
export async function presentChunk(root: string, options: NextChunkOptions): Promise<PresentedChunk> {
  const result = await nextChunk(root, options);
  if (result.done) throw new Error("expected a chunk to be presented, but every chunk was skipped");
  const { done: _done, ...presented } = result;
  return presented;
}

/** `sum` written another way, and a chunker reply that takes chunk 001 there, or to `content`. */
export const SUM_FUNCTION = "export function sum(a, b) {\n  return a + b;\n}\n";
export const alternativeReply = (content = SUM_FUNCTION) => ({
  approach: "A function declaration instead of an arrow function.",
  title: "Add sum as a function",
  intent: "Declares sum with the function keyword.",
  files: [{ path: "src/sum.mjs", content }],
});

/** Scripted reconciler (and, for completions, chunker) models for `approve`'s `reconcile` option. */
export function reconcileModels(
  reconcilerReplies: unknown[],
  chunkerReplies: unknown[] = [],
): {
  reconciler: ReturnType<typeof scriptedProvider>;
  chunker: ReturnType<typeof scriptedProvider>;
  reconcile: { providerFor: (role: Role) => ModelProvider; env: NodeJS.ProcessEnv };
} {
  const reconciler = scriptedProvider(reconcilerReplies.map((r) => JSON.stringify(r)));
  const chunker = scriptedProvider(chunkerReplies.map((r) => JSON.stringify(r)));
  return {
    reconciler,
    chunker,
    reconcile: {
      providerFor: (role) => (role === "reconciler" ? reconciler.provider : chunker.provider),
      env: process.env,
    },
  };
}

/** A reconciler reply with one confident style item covering `hunks`. */
export function styleReply(hunks: string[] = ["h1"], convention = "Start each module with a comment."): unknown {
  return { items: [{ hunks, category: "style", summary: "Adds a comment.", confidence: 0.9, convention }] };
}

export const R_A = "export const a = 1;\n";
export const R_B = 'import { a } from "./a.mjs";\nexport const b = a + 1;\n';
export const R_C = "export const c = 3;\n";
export const R_D = 'import { c } from "./c.mjs";\nexport const d = c * 2;\n';
export const R_E = 'import { b } from "./b.mjs";\nexport const e = b * 10;\n';
export const R_TEST = 'import { e } from "./src/e.mjs";\nif (e !== 20) process.exit(1);\n';

/**
 * Five single-file chunks with two independent strands: 001 a → 002 b → 005 e (with the test), and 003 c → 004 d.
 * A change to chunk 003 should only touch chunk 004.
 */
export const REPLAN_SETUP = {
  answerKey: {
    "src/a.mjs": R_A,
    "src/b.mjs": R_B,
    "src/c.mjs": R_C,
    "src/d.mjs": R_D,
    "src/e.mjs": R_E,
    "test.mjs": R_TEST,
  },
  plan: {
    chunks: [
      planned("001", ["src/a.mjs"]),
      planned("002", ["src/b.mjs"], { dependsOn: ["001"] }),
      planned("003", ["src/c.mjs"]),
      planned("004", ["src/d.mjs"], { dependsOn: ["003"] }),
      planned("005", ["src/e.mjs", "test.mjs"], { dependsOn: ["002"] }),
    ],
  },
};

/** Explainer replies for the five chunks of `REPLAN_SETUP`, in order. */
export const REPLAN_EXPLANATIONS = [
  explanationReply("src/a.mjs", 1, true),
  explanationReply("src/b.mjs", 2, true),
  explanationReply("src/c.mjs", 1, true),
  explanationReply("src/d.mjs", 2, true),
  explanationReply("src/e.mjs", 2, false),
];

/** The diagnosis `diagnosingFixes` answers with. */
export const AUTO_DIAGNOSIS = {
  cause: "The last attempt fails LarkCode's checks.",
  fix: "Fix what the checks report.",
};

/**
 * `provider`, answering every fix round's diagnosis request (see `fix-diagnosis.ts`) with `AUTO_DIAGNOSIS`, without
 * using up or recording a scripted reply, so delivery tests script only the chunks they check.
 */
export function diagnosingFixes(provider: ModelProvider): ModelProvider {
  return {
    ...provider,
    generateText: (request) =>
      request.json?.name === "fix_diagnosis"
        ? Promise.resolve({ text: JSON.stringify(AUTO_DIAGNOSIS), usage: {}, finishReason: "stop", warnings: [] })
        : provider.generateText(request),
  };
}

/** How a plain text measures in a page audit, for comparing pages with mocks. */
export function textStyle(changes: Partial<TextStyle> = {}): TextStyle {
  return {
    text: "Join",
    element: "button.join",
    family: "Inter",
    size: 16,
    weight: 600,
    lineHeight: 24,
    letterSpacing: 0,
    transform: "none",
    color: "#ffffff",
    background: "#b5432a",
    box: {
      radius: 12,
      isRound: false,
      borderWidth: 0,
      borderColor: null,
      hasShadow: false,
      padding: [12, 20, 12, 20],
    },
    ...changes,
  };
}
