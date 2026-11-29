import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider } from "@stepwise/providers";
import { scriptedProvider } from "@stepwise/providers/testing";
import type { Role } from "@stepwise/schema";
import type { PlannedChunk } from "./chunk-plan.js";
import { type NextChunkOptions, nextChunk, type PresentedChunk } from "./delivery.js";
import { initHarness } from "./init.js";
import { planSession } from "./planning.js";
import { approve } from "./session.js";
import { writeSpec } from "./spec.js";
import { HarnessStore } from "./store.js";
import { makeRepoWithCommit, specDraftFixture } from "./test-utils.js";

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

const planned = (id: string, files: string[], extra: Partial<PlannedChunk> = {}): PlannedChunk => ({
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
 * A repository with one commit whose three-chunk plan is approved: the session is at GENERATE_CHUNK for chunk 001.
 * `dir` must be an empty temporary folder.
 */
export async function deliveringProject(dir: string): Promise<{ root: string; store: HarnessStore }> {
  await makeRepoWithCommit(dir);
  await initHarness(dir);
  await writeFile(join(dir, "build.mjs"), BUILD_SCRIPT);
  const spec = scriptedProvider([JSON.stringify(specDraftFixture(CHECKS))]);
  await writeSpec(dir, { kind: "request", request: "sum numbers" }, { providerFor: () => spec.provider });
  await approve(dir);
  const planner = scriptedProvider([
    JSON.stringify({ files: Object.entries(ANSWER_KEY_FILES).map(([path, content]) => ({ path, content })) }),
  ]);
  const chunker = scriptedProvider([JSON.stringify(PLAN)]);
  await planSession(dir, {
    providerFor: (role) => (role === "planner" ? planner.provider : chunker.provider),
    env: process.env,
  });
  await approve(dir);
  return { root: dir, store: new HarnessStore(dir) };
}

/** An explainer reply with one annotation on `file` ending at `endLine`, and a `next` exactly when `hasNext`. */
export function explanationReply(file: string, endLine: number, hasNext: boolean): string {
  return JSON.stringify({
    summary: `Adds code to ${file}.`,
    annotations: [{ file, range: { startLine: 1, endLine }, kind: "block", text: "What this does." }],
    whyNotes: [{ decision: "Plain functions", alternative: "A class", reason: "Nothing to hold state for." }],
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
  return {
    explainer,
    chunker,
    providerFor: (role) => (role === "explainer" ? explainer.provider : chunker.provider),
  };
}

/** `nextChunk`, for tests that expect a chunk to be presented: fails when the session reached DONE instead. */
export async function presentChunk(root: string, options: NextChunkOptions): Promise<PresentedChunk> {
  const result = await nextChunk(root, options);
  if (result.done) throw new Error("expected a chunk to be presented, but every chunk was skipped");
  const { done: _done, ...presented } = result;
  return presented;
}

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
