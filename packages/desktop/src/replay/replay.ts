import { cp, lstat, mkdir, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  apiKeyEnvNames,
  CheckWorktree,
  type ChunkStart,
  type ChunkWriterOptions,
  changedFiles,
  designReviewFor,
  errorMessage,
  GitHelper,
  generateForPlan,
  HARNESS_FILES,
  HarnessStore,
  hasErrorCode,
  LarkCodeError,
  type PageCapture,
  type PageRenderer,
  projectBefore,
  projectStateDir,
  reviewChunkDesign,
  scrubEnv,
  textsForLater,
  withActivity,
} from "@larkcode/core";
import type { ModelProvider } from "@larkcode/providers";
import { chunkSettings, type LogEvent, type PlanChunk, type Role } from "@larkcode/schema";

// Writes one chunk of a real project again, once for each way a chunk can start, on copies: for comparing them. A
// development tool: nothing in the app uses it.

/** What `replayChunk` needs. */
export interface ReplayOptions {
  /** The project to copy. Neither it nor its state folder is ever changed. */
  projectRoot: string;
  /** Its state folder. */
  stateDir: string;
  /** The chunk to write again: its id, or its title. */
  chunk: string;
  /** Which ways to write it, in order. */
  starts: readonly ChunkStart[];
  /** An empty folder for the copies. LarkCode's own folder (`LARKCODE_CONFIG_DIR`) must be inside it. */
  workDir: string;
  /** The models for a copy, given its store so that they can log their calls there. */
  providersFor: (store: HarnessStore) => Promise<(role: Role) => ModelProvider>;
  /** The environment the project's commands run with. */
  env: ChunkWriterOptions["env"];
  renderPage?: PageRenderer;
  /** A design (`spec.md`) for the copies, in place of the project's. */
  spec?: string;
  /** Hears each note LarkCode writes as it works. */
  onNote?: (start: ChunkStart, note: string) => void;
  /** Hears each run as it ends, so that nothing already paid for is lost if a later one is stopped. */
  onRun?: (run: ReplayRun) => Promise<void>;
  signal?: AbortSignal;
}

/** What one role's model calls used. */
export interface ReplayUsage {
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Requests stopped at the thinking limit, and about how much they had sent: not in the counts above. */
  stoppedCalls: number;
  stoppedInputTokens: number;
}

/** One way of writing the chunk: what it cost and what came of it. */
export interface ReplayRun {
  start: ChunkStart;
  ms: number;
  usage: Partial<Record<Role, ReplayUsage>>;
  result:
    | { ok: false; error: string }
    | {
        ok: true;
        /** The copy the chunk was written in, and the commit with it. */
        root: string;
        sha: string;
        /** "pass", or the check that fails and how. */
        checks: string;
        /** Where the page differs from its mock because of the chunk; undefined when the chunk has no page to measure. */
        mockDifferences: string[] | undefined;
        /** What couldn't be measured, and why. */
        measureNotes: string[];
        files: { path: string; content: string }[];
        patch: string;
        /** The finished page at each width, then the mocks it was measured against. */
        screenshots: PageCapture[];
      };
}

/**
 * Writes `options.chunk` again from the files it was first written on, once per `options.starts`.
 * @throws LarkCodeError when the chunk was never written, or `workDir` isn't set up as asked.
 */
export async function replayChunk(options: ReplayOptions): Promise<{ chunk: PlanChunk; runs: ReplayRun[] }> {
  const source = new HarnessStore(options.projectRoot, options.stateDir);
  const plan = await source.readPlan();
  const index = plan.chunks.findIndex((chunk) => chunk.id === options.chunk || chunk.title === options.chunk);
  const planned = plan.chunks[index];
  if (!planned) {
    const known = plan.chunks.map((chunk) => `${chunk.id} ${chunk.title}`).join("\n");
    throw new LarkCodeError(`No chunk "${options.chunk}" in the plan. It has:\n${known}`);
  }
  const written = (await source.tryReadChunk(planned.id)) ?? (await source.tryReadPrefetch(planned.id))?.chunk;
  if (!written) throw new LarkCodeError(`"${planned.title}" hasn't been written yet, so there is nothing to compare.`);
  // As it was before anyone looked at it.
  const chunk: PlanChunk = { ...planned, status: "pending" };
  const runs: ReplayRun[] = [];
  // One after the other: at the same time they would slow each other's checks down.
  for (const start of options.starts) {
    const run = await replayOnce(options, { start, index, chunk, baseSha: written.baseSha });
    await options.onRun?.(run);
    runs.push(run);
  }
  return { chunk, runs };
}

interface Replayed {
  start: ChunkStart;
  index: number;
  chunk: PlanChunk;
  baseSha: string;
}

async function replayOnce(options: ReplayOptions, replayed: Replayed): Promise<ReplayRun> {
  const { start, chunk, index, baseSha } = replayed;
  const store = await copyProject(options, start);
  const config = await store.readConfig();
  await store.writeConfig({ ...config, chunks: { ...chunkSettings(config), loop: true, lean: start === "lean" } });
  const git = new GitHelper(store.projectRoot, { signal: options.signal });
  const providerFor = await options.providersFor(store);
  const [spec, plan, settings] = await Promise.all([
    store.readText(HARNESS_FILES.spec),
    store.readPlan(),
    store.readConfig(),
  ]);
  const { env, renderPage, signal } = options;
  const startedAt = Date.now();
  let sha: string;
  try {
    ({ sha } = await withActivity(
      (activity) => activity.isNote && options.onNote?.(start, activity.message),
      () =>
        generateForPlan({
          root: store.projectRoot,
          store,
          git,
          plan,
          index,
          options: { providerFor, env, renderPage, signal },
          now: () => new Date(),
          config: settings,
          spec,
          baseSha,
          planChunk: chunk,
          onProgress: () => {},
        }),
    ));
  } catch (err) {
    if (signal?.aborted) throw err;
    const usage = usageByRole(await store.readLog());
    return { start, ms: Date.now() - startedAt, usage, result: { ok: false, error: errorMessage(err) } };
  }
  const ms = Date.now() - startedAt;
  const usage = usageByRole(await store.readLog());
  const files = await changedFiles(git, baseSha, sha);
  const measureNotes: string[] = [];
  const measured = await withActivity(
    (activity) => activity.isNote && measureNotes.push(activity.message),
    () => measure(options, { store, git, sha, spec, replayed }),
  );
  return {
    start,
    ms,
    usage,
    result: {
      ok: true,
      root: store.projectRoot,
      sha,
      ...measured,
      measureNotes,
      files: wholeFiles(files),
      patch: await git.diff(baseSha, sha, ["."]),
    },
  };
}

/** Copies the project's files and git data, and its state, into `workDir`; what git ignores stays behind. */
async function copyProject(options: ReplayOptions, start: ChunkStart): Promise<HarnessStore> {
  const { projectRoot, stateDir, workDir } = options;
  const root = join(workDir, start, basename(projectRoot));
  await mkdir(root, { recursive: true });
  const target = projectStateDir(root);
  if (!target.startsWith(join(workDir, ""))) {
    throw new LarkCodeError(
      `Set LARKCODE_CONFIG_DIR to a folder in ${workDir}: the copies' state would go to ${target}.`,
    );
  }
  if ((await readdir(root)).length > 0) throw new LarkCodeError(`${root} isn't empty. Start with an empty folder.`);
  await cp(join(projectRoot, ".git"), join(root, ".git"), { recursive: true });
  for (const path of await new GitHelper(projectRoot).listFiles()) {
    // Git still lists a file the user deleted without committing that.
    if (!(await exists(join(projectRoot, path)))) continue;
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(join(projectRoot, path), join(root, path), { recursive: true, verbatimSymlinks: true });
  }
  await cp(stateDir, target, { recursive: true });
  const store = new HarnessStore(root);
  // So that the log holds this run only.
  await rm(store.path(HARNESS_FILES.log), { force: true });
  await store.removeResumeJournal();
  if (options.spec !== undefined) await store.writeText(HARNESS_FILES.spec, options.spec);
  return store;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return false;
    throw err;
  }
}

/** Runs all the checks on the finished chunk and measures its page against the mocks, without asking any model. */
async function measure(
  options: ReplayOptions,
  {
    store,
    git,
    sha,
    spec,
    replayed,
  }: { store: HarnessStore; git: GitHelper; sha: string; spec: string; replayed: Replayed },
): Promise<{ checks: string; mockDifferences: string[] | undefined; screenshots: PageCapture[] }> {
  const { chunk, baseSha, index } = replayed;
  const [config, plan, answerKey] = await Promise.all([store.readConfig(), store.readPlan(), store.readAnswerKey()]);
  const env = scrubEnv(options.env, apiKeyEnvNames(config));
  const worktree = new CheckWorktree(git, { checks: config.checks, env, signal: options.signal });
  const screenshots: PageCapture[] = [];
  const { renderPage } = options;
  const recording: PageRenderer | undefined = renderPage && {
    capture: async (url, request) => {
      const captures = await renderPage.capture(url, request);
      screenshots.push(...captures);
      return captures;
    },
  };
  try {
    const outcome = await worktree.run(sha, ["setup", "build", "test"]);
    const checks = outcome.ok
      ? "pass"
      : `${outcome.step} fails: ${(outcome.result.failureLines ?? []).slice(0, 5).join(" | ")}`;
    const design = await designReviewFor({
      store,
      // No reviewer: only what can be measured.
      config: { ...config, design: { review: false } },
      spec,
      planChunk: chunk,
      options: { providerFor: noModel, env: options.env, renderPage: recording, signal: options.signal },
      worktree,
      env,
      startSha: answerKey.baseSha,
    });
    if (!design || !recording) return { checks, mockDifferences: undefined, screenshots };
    const [files, before, existingPaths] = await Promise.all([
      changedFiles(git, baseSha, sha),
      Promise.all(chunk.files.map(async (path) => ({ path, content: await git.tryShowFile(baseSha, path) }))),
      git.listFilesAt(baseSha),
    ]);
    const laterChunks = plan.chunks.slice(index + 1);
    // Thorough for either way of writing it, so both are measured alike.
    const { issues } = await reviewChunkDesign(
      { ...design, depth: "thorough" },
      {
        sha,
        files: wholeFiles(files),
        chunk,
        laterChunks,
        textsForLater: (at) => textsForLater(git, { baseSha, sha: at }, laterChunks),
        before: await projectBefore({ git, baseSha, existingPaths, files: before, startSha: answerKey.baseSha }),
      },
    );
    return { checks, mockDifferences: screenshots.length === 0 ? undefined : issues, screenshots };
  } finally {
    await worktree.dispose();
  }
}

/** `files` without the deleted ones, which have no content. */
function wholeFiles(
  files: readonly { path: string; content: string | undefined }[],
): { path: string; content: string }[] {
  return files.flatMap(({ path, content }) => (content === undefined ? [] : [{ path, content }]));
}

function noModel(role: Role): ModelProvider {
  throw new Error(`Measuring a replayed chunk asked for the ${role}, but it uses no models.`);
}

/** What each role's calls in `log` used. */
export function usageByRole(log: readonly LogEvent[]): Partial<Record<Role, ReplayUsage>> {
  const usage: Partial<Record<Role, ReplayUsage>> = {};
  for (const event of log) {
    if (event.type !== "model-call") continue;
    const sum = usage[event.role] ?? {
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      stoppedCalls: 0,
      stoppedInputTokens: 0,
    };
    usage[event.role] = {
      calls: sum.calls + 1,
      inputTokens: sum.inputTokens + (event.inputTokens ?? event.promptTokens ?? 0),
      cachedInputTokens: sum.cachedInputTokens + (event.cacheReadTokens ?? 0),
      outputTokens: sum.outputTokens + (event.outputTokens ?? 0),
      stoppedCalls: sum.stoppedCalls + (event.stoppedInputTokens === undefined ? 0 : 1),
      stoppedInputTokens: sum.stoppedInputTokens + (event.stoppedInputTokens ?? 0),
    };
  }
  return usage;
}
