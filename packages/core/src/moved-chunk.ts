import { t } from "@larkcode/i18n";
import type { Chunk, Config, PlanChunk } from "@larkcode/schema";
import { narrate } from "./activity.js";
import { logCheckRun } from "./call-log.js";
import { changedFiles } from "./changed-files.js";
import { apiKeyEnvNames, CheckWorktree, rememberingRuns, scrubEnv, smokeSteps } from "./checks.js";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { type ChunkWriterOptions, explainChunk } from "./chunk-writer.js";
import { isLockfile } from "./generated-files.js";
import type { FileContent, GitHelper } from "./git.js";
import { withLockfiles } from "./lockfiles.js";
import { settleClashes } from "./merge-clashes.js";
import type { HarnessStore } from "./store.js";

/**
 * What `movedOntoFix` needs: the chunk on show, where a fix was made since the next one was written, and that next
 * one's plan entry.
 */
export interface MoveContext {
  store: HarnessStore;
  git: GitHelper;
  options: ChunkWriterOptions;
  config: Config;
  spec: string;
  explaining: Pick<Parameters<typeof explainChunk>[0], "plan" | "index">;
  current: PlanChunk;
  next: PlanChunk;
  /** The current chunk as it is now, which the next one has to fit. */
  baseSha: string;
}

/**
 * The next chunk, written before the user had the current one fixed, or had a fix put before it as the current one, on
 * top of that fix: its changes merged in and checked again. A model is asked only where both changed the same lines,
 * and to explain files whose text moved. A small fix would otherwise cost the next chunk too, which takes minutes to
 * write. Undefined when it was written on something else, the two can't be put together, or its checks fail: then it
 * is written afresh.
 */
export async function movedOntoFix(context: MoveContext): Promise<Chunk | undefined> {
  const { store, git, options, config, spec, explaining, current, next, baseSha } = context;
  const kept = await store.tryReadPrefetch(next.id);
  if (kept === undefined || kept.approved === true || JSON.stringify(kept.planChunk) !== JSON.stringify(next)) return;
  const wasFixed = current.attempts.some((attempt) => attempt.kind === "fix" && attempt.sha === kept.baseSha);
  if (!wasFixed && !(await wasPutBefore(context, kept.baseSha))) return;
  const fix = current.attempts.at(-1)?.reason ?? current.intent;
  const merged = await mergedFiles(git, { from: kept.baseSha, to: kept.chunk.appliedSha, onto: baseSha }, (clashing) =>
    settleClashes(options.providerFor("chunker"), clashing, { chunk: next, fix, signal: options.signal }),
  );
  if (merged === undefined) return;
  const written = await git.commitFiles({ base: baseSha, ...merged, message: `LarkCode: chunk ${next.id}` });
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
    onRun: logCheckRun(store),
  });
  try {
    const steps = ["setup" as const, ...smokeSteps(await git.listFilesAt(written))];
    const outcome = await rememberingRuns(worktree, git, baseSha, next.verify).run(written, steps);
    if (!outcome.ok) return;
    const sha = await withLockfiles(git, worktree, { baseSha, sha: written });
    const files = await changedFiles(git, baseSha, sha);
    const isSameText = !merged.files.some((file) => file.isMerged);
    const explanation = isSameText
      ? {}
      : await explainChunk({ store, options, config, spec, ...explaining, planChunk: next, files });
    narrate(t`The next chunk was already written, so I put it on top of the fix and checked it again.`);
    return {
      ...kept.chunk,
      ...explanation,
      baseSha,
      appliedSha: sha,
      changes: files.map((file) => ({ file: file.path, patch: file.patch })),
    };
  } finally {
    await worktree.dispose();
  }
}

/** Whether the current chunk is a fix the user put before the next one, which was written on the same files as it. */
async function wasPutBefore({ store, git, current }: MoveContext, keptBaseSha: string): Promise<boolean> {
  if (!current.addedFix) return false;
  const shown = await store.tryReadChunk(current.id);
  return shown !== undefined && !(await git.hasChanges(keptBaseSha, shown.baseSha, PROJECT_PATHSPEC));
}

/**
 * The files changed between `from` and `to`, with those changes made to `onto` instead, `settle` deciding where both
 * changed the same lines. Undefined when that can't be done, such as for a file one side deleted.
 */
async function mergedFiles(
  git: GitHelper,
  { from, to, onto }: { from: string; to: string; onto: string },
  settle: (files: readonly FileContent[]) => Promise<ReadonlyMap<string, string> | undefined>,
): Promise<{ files: (FileContent & { isMerged: boolean })[]; deleted: string[] } | undefined> {
  const files: (FileContent & { isMerged: boolean })[] = [];
  const deleted: string[] = [];
  const clashing: FileContent[] = [];
  for (const path of (await git.changedFiles(from, to, PROJECT_PATHSPEC)).filter((file) => !isLockfile(file))) {
    const [base, other, current] = await Promise.all([from, to, onto].map((sha) => git.tryShowFile(sha, path)));
    if (current === base) {
      if (other === undefined) deleted.push(path);
      else files.push({ path, content: other, isMerged: false });
      continue;
    }
    if (base === undefined || other === undefined || current === undefined) return undefined;
    const { text, clashes } = await git.mergeWithClashes({ current, base, other });
    files.push({ path, content: text, isMerged: true });
    if (clashes > 0) clashing.push({ path, content: text });
  }
  if (clashing.length === 0) return { files, deleted };
  const settled = await settle(clashing);
  if (settled === undefined) return undefined;
  return { files: files.map((file) => ({ ...file, content: settled.get(file.path) ?? file.content })), deleted };
}
