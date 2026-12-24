import { resolve } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { type Chunk, type Cursor, type ManualTests, manualTestMode, type Plan, type Role } from "@larkcode/schema";
import { currentChunk } from "./chunk-state.js";
import { explainedFiles } from "./chunk-writer.js";
import { findEntryPoints, missingEntryPoints } from "./entry-points.js";
import { LarkCodeError } from "./errors.js";
import type { ExplainedFile } from "./explain.js";
import { GitHelper } from "./git.js";
import { manualTestsPromptFor, type NotRunnableYet } from "./manual-tests-prompt.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { assertNotReadOnly } from "./read-only.js";
import { runRole } from "./roles.js";
import { collectRunInfo } from "./run-info.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { unwiredFilesInCommit } from "./wiring.js";

/** Progress while manual tests are written, for a client to show. */
export type ManualTestsEvent = { type: "manual-tests-writing" };

/** Options for `startManualTests`, which calls the explainer. */
export interface ManualTestsOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  onProgress?: (event: ManualTestsEvent) => void;
}

/** Where a chunk's manual tests stand: not written yet, some still to check off, or all checked off (or none to do). */
export type ManualTestsStatus = "not-started" | "checking" | "done";

/** The status of `manualTests` (undefined when none have been written for the presented chunk). */
export function manualTestsStatus(manualTests: ManualTests | undefined): ManualTestsStatus {
  if (!manualTests) return "not-started";
  return manualTests.tests.every((test) => test.checked) ? "done" : "checking";
}

/** The manual tests on the chunk as it is presented now, or undefined when there are none (or only older ones). */
export async function readCurrentManualTests(store: HarnessStore, chunk: Chunk): Promise<ManualTests | undefined> {
  const manualTests = await store.tryReadManualTests(chunk.id);
  return manualTests?.appliedSha === chunk.appliedSha ? manualTests : undefined;
}

/** The presented chunk's manual tests. */
export interface ManualTestsState {
  manualTests: ManualTests;
  /** True when this call had them written; false when they were already there. */
  isNew: boolean;
}

/**
 * Has the explainer suggest manual tests for the presented chunk at VERIFY, or returns the ones already suggested
 * (with what the user has checked off so far).
 * @throws LarkCodeError at the wrong phase or when the explainer fails.
 */
export async function startManualTests(projectRoot: string, options: ManualTestsOptions): Promise<ManualTestsState> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "write manual tests");
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["VERIFY"], "suggest manual tests");
  const plan = await store.readPlan();
  const { planChunk, index } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  const existing = await readCurrentManualTests(store, chunk);
  if (existing) {
    // Put the test data back in case it went (a restored checkpoint, say) while the tests were still being tried.
    await store.writeManualTestData(existing.testData ?? []);
    return { manualTests: existing, isNew: false };
  }

  options.onProgress?.({ type: "manual-tests-writing" });
  const git = new GitHelper(root, { signal: options.signal });
  const [config, spec, files, runnable] = await Promise.all([
    store.readConfig(),
    store.readText(HARNESS_FILES.spec),
    explainedFiles(git, chunk.baseSha, chunk.appliedSha),
    runnableAt(git, chunk.appliedSha, plan, index),
  ]);
  const [unwired, runInfo] = await Promise.all([
    unwiredInChunk(git, chunk, files, runnable.paths),
    collectRunInfo(runnable.paths, (path) => git.tryShowFile(chunk.appliedSha, path)),
  ]);
  const builtSoFar = plan.chunks
    .slice(0, index)
    .filter((c) => c.status === "approved" || c.status === "partial" || c.status === "skipped");
  const { value: draft } = await runRole(
    options.providerFor("explainer"),
    manualTestsPromptFor(
      runnable.notRunnableYet.map((n) => n.entry),
      runnable.paths,
      config.checks,
    ),
    {
      spec,
      depth: config.depth,
      checks: config.checks,
      planChunk,
      chunk,
      builtSoFar,
      files,
      notRunnableYet: runnable.notRunnableYet,
      unwired,
      runInfo,
    },
    { signal: options.signal },
  );
  const manualTests: ManualTests = {
    chunkId: chunk.id,
    appliedSha: chunk.appliedSha,
    note: draft.note,
    prerequisites: draft.prerequisites,
    tests: draft.tests.map((test) => ({ ...test, checked: false })),
    testData: draft.testData,
  };
  await store.writeManualTestData(draft.testData);
  await store.writeManualTests(manualTests);
  // Read back, so the steps name the test data where it really is.
  return { manualTests: (await store.tryReadManualTests(chunk.id)) ?? manualTests, isNew: true };
}

/**
 * The files in the project at `sha` (the chunk applied), and the entry points its package.json scripts run that aren't
 * there yet, each with the later chunk (after plan index `index`) that adds it.
 */
async function runnableAt(
  git: GitHelper,
  sha: string,
  plan: Plan,
  index: number,
): Promise<{ paths: string[]; notRunnableYet: NotRunnableYet[] }> {
  const paths = await git.listFilesAt(sha);
  const manifests = new Map<string, string>();
  for (const path of paths) {
    if (!path.endsWith("package.json") || path.split("/").includes("node_modules")) continue;
    const content = await git.tryShowFile(sha, path);
    if (content !== undefined) manifests.set(path, content);
  }
  const later = plan.chunks.slice(index + 1);
  const notRunnableYet = missingEntryPoints(findEntryPoints(manifests), paths).map((entry) => ({
    entry,
    arrivesIn: later.find((c) => c.files.includes(entry.path))?.title,
  }));
  return { paths, notRunnableYet };
}

/** The files `chunk` adds that nothing in the project (with the chunk applied) uses yet. */
async function unwiredInChunk(
  git: GitHelper,
  chunk: Chunk,
  files: readonly ExplainedFile[],
  paths: readonly string[],
): Promise<string[]> {
  const added: { path: string; content: string }[] = [];
  for (const { path, content } of files) {
    if (content !== undefined && (await git.tryShowFile(chunk.baseSha, path)) === undefined)
      added.push({ path, content });
  }
  return unwiredFilesInCommit(git, { baseSha: chunk.baseSha, sha: chunk.appliedSha, paths }, added);
}

/** Which tests to check off (or un-check), by 1-based number. */
export interface CheckManualTestsInput {
  numbers: readonly number[];
  checked: boolean;
}

/**
 * Checks off (or un-checks) manual tests on the presented chunk at VERIFY and returns them. Checking off the last
 * one doesn't move the session: approving the chunk does.
 * @throws LarkCodeError at the wrong phase, before the tests are written, or for a number that isn't a test (nothing
 * changes then).
 */
export async function checkManualTests(projectRoot: string, input: CheckManualTestsInput): Promise<ManualTests> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "check off manual tests");
  const store = new HarnessStore(resolve(projectRoot));
  const cursor = await store.readCursor();
  requirePhase(cursor, ["VERIFY"], "check off manual tests");
  const { planChunk } = currentChunk(await store.readPlan(), cursor);
  const manualTests = await readCurrentManualTests(store, await store.readChunk(planChunk.id));
  if (!manualTests) {
    throw new LarkCodeError(`"${planChunk.title}" has no manual tests yet. Run "larkcode verify" to get them.`);
  }
  const count = manualTests.tests.length;
  const unknown = input.numbers.filter((n) => !Number.isInteger(n) || n < 1 || n > count);
  if (input.numbers.length === 0 || unknown.length > 0) {
    throw new LarkCodeError(
      count === 0
        ? `"${planChunk.title}" has nothing to test by hand: run "larkcode approve".`
        : `Give test numbers from 1 to ${count}${unknown.length > 0 ? ` (not ${unknown.join(", ")})` : ""}.`,
    );
  }
  const numbers = new Set(input.numbers);
  const updated: ManualTests = {
    ...manualTests,
    tests: manualTests.tests.map((test, i) => (numbers.has(i + 1) ? { ...test, checked: input.checked } : test)),
  };
  await store.writeManualTests(updated);
  return updated;
}

/**
 * Leaves VERIFY for the chunk's decision. When every manual test is checked off it logs that they passed; otherwise
 * it skips them, logging the skip. Returns the new cursor.
 * @throws LarkCodeError when tests are still to check and the project gates on manual tests.
 */
export async function leaveManualTests(
  store: HarnessStore,
  cursor: Cursor,
  options: { now: () => Date },
): Promise<Cursor> {
  const [config, plan] = await Promise.all([store.readConfig(), store.readPlan()]);
  const { planChunk } = currentChunk(plan, cursor);
  const manualTests = await readCurrentManualTests(store, await store.readChunk(planChunk.id));
  const ts = options.now().toISOString();
  if (manualTests && manualTestsStatus(manualTests) === "done") {
    await store.appendLog({
      ts,
      type: "manual-tests",
      chunkId: planChunk.id,
      outcome: "passed",
      count: manualTests.tests.length,
    });
    return moveTo(store, cursor, "AWAIT_DECISION", options);
  }
  if (manualTestMode(config) === "gated") throw manualTestsToDoError(planChunk.title, manualTests);
  await store.appendLog({ ts, type: "manual-tests", chunkId: planChunk.id, outcome: "skipped" });
  return moveTo(store, cursor, "AWAIT_DECISION", options);
}

/** What's left before a chunk (named by its title) with gated manual tests can be approved. */
export function manualTestsToDoError(title: string, manualTests: ManualTests | undefined): LarkCodeError {
  const howToTurnOff =
    '(To make manual tests optional, run "larkcode config set manualTests.mode optional" or use Settings.)';
  if (!manualTests) {
    return new LarkCodeError(
      `"${title}" has manual tests to check off before you can approve it: run "larkcode verify". ${howToTurnOff}`,
    );
  }
  const open = manualTests.tests.flatMap((test, i) => (test.checked ? [] : [i + 1]));
  return new LarkCodeError(
    `Check off every manual test on "${title}" before you approve it (still to do: ${open.join(", ")}). ` +
      `Run "larkcode verify" to see them. If one fails, fix the code or "larkcode reject" the chunk. ${howToTurnOff}`,
  );
}

/**
 * Skips the manual tests on the presented chunk where they are optional (or moves on when every test is checked off):
 * the session moves to AWAIT_DECISION.
 * @throws LarkCodeError at the wrong phase, or when the project gates on manual tests and some aren't checked off.
 */
export async function skipManualTests(projectRoot: string, options: SessionOptions = {}): Promise<void> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "skip the manual tests");
  const store = new HarnessStore(resolve(projectRoot));
  const cursor = await store.readCursor();
  requirePhase(cursor, ["VERIFY"], "skip manual tests");
  await leaveManualTests(store, cursor, { now: options.now ?? (() => new Date()) });
}
