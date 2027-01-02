import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { msg, t, textOf } from "@larkcode/i18n";
import type { HarnessProblem, RecoveryMethod } from "@larkcode/schema";
import { LarkCodeError } from "./errors.js";
import { GitHelper, type ListedCheckpoint } from "./git.js";
import { checkHarness, isRepairable } from "./harness-health.js";
import { ATTACHMENTS_DIR, CHAT_FILES_DIR, HARNESS_DIR, HARNESS_FILES, HarnessStore, parseLogLines } from "./store.js";

/** Checkpoint labels that back up the state folder before a recovery changes it. They hold the broken files. */
const BACKUP_LABELS = {
  repair: "before-repair",
  restore: "before-restore",
  reset: "before-start-fresh",
} as const;

/** How many of the newest checkpoints are searched for one whose copy of the state is sound. */
const MAX_RESTORE_CANDIDATES = 30;

/** Options every recovery takes. */
export interface RecoveryOptions {
  now?: () => Date;
  signal?: AbortSignal;
}

/** Where a recovery saved the files it changed: a checkpoint ref, or a folder when the project isn't a git repo. */
export interface HarnessBackup {
  readonly kind: "checkpoint" | "folder";
  readonly location: string;
}

/** What `repairHarness` did. */
export interface RepairResult {
  /** Undefined when nothing needed repairing, so nothing was changed. */
  readonly backup: HarnessBackup | undefined;
  readonly fixed: readonly HarnessProblem[];
  /** What is still wrong: problems that need a restore or a fresh start. */
  readonly remaining: readonly HarnessProblem[];
}

/**
 * Fixes every problem `checkHarness` finds that can be fixed in place (see `HarnessRepair`), after backing up
 * the state folder. Problems that need a restore are left, and returned in `remaining`.
 */
export async function repairHarness(projectRoot: string, options: RecoveryOptions = {}): Promise<RepairResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const problems = await checkHarness(root);
  const fixable = problems.filter(isRepairable);
  if (fixable.length === 0) return { backup: undefined, fixed: [], remaining: problems };

  const backup = await backupHarness(root, BACKUP_LABELS.repair, { now, signal: options.signal });
  const store = new HarnessStore(root);
  // The log goes first, so the transition written when the session goes back to its decision lands in a sound log.
  const order = { "drop-bad-lines": 0, remove: 1, "back-to-decision": 2, restore: 3 } as const;
  for (const problem of [...fixable].sort((a, b) => order[a.repair] - order[b.repair])) {
    switch (problem.repair) {
      case "drop-bad-lines":
        await dropBadLogLines(store);
        break;
      case "remove":
        await rm(store.path(problem.file), { force: true });
        break;
      case "back-to-decision":
        await rm(store.path(problem.file), { force: true });
        await backToDecision(store, now);
        break;
      case "restore":
        break;
    }
  }
  return { backup, fixed: fixable, remaining: await checkHarness(root) };
}

/**
 * The newest checkpoint whose copy of the state passes `checkHarness`, which `restoreHarness` would restore, or
 * undefined when there is none (or the project isn't a git repository). Backups taken before a recovery are skipped.
 */
export async function findRestorePoint(
  projectRoot: string,
  options: { signal?: AbortSignal } = {},
): Promise<ListedCheckpoint | undefined> {
  const git = new GitHelper(resolve(projectRoot), { signal: options.signal });
  if (!(await git.isRepo())) return undefined;
  const backupLabels = Object.values(BACKUP_LABELS);
  const candidates = (await git.listCheckpoints())
    .filter((checkpoint) => !backupLabels.some((label) => checkpointLabel(checkpoint).startsWith(label)))
    .slice(0, MAX_RESTORE_CANDIDATES);
  for (const checkpoint of candidates) {
    if (await isSoundAt(git, checkpoint.sha)) return checkpoint;
  }
  return undefined;
}

/**
 * Replaces the state folder with its copy in the newest sound checkpoint (see `findRestorePoint`), after backing it up.
 * The project's own files are left as they are: LarkCode treats what changed since as the user's edits.
 * @throws LarkCodeError when no checkpoint has a sound copy.
 */
export async function restoreHarness(
  projectRoot: string,
  options: RecoveryOptions = {},
): Promise<{ backup: HarnessBackup; restored: ListedCheckpoint }> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const restored = await findRestorePoint(root, options);
  if (!restored) {
    throw new LarkCodeError(
      t`No checkpoint has a usable copy of LarkCode's files for this project. Start fresh instead: your code stays as it is.`,
    );
  }
  const git = new GitHelper(root, { signal: options.signal });
  const files = await stateFilesAt(git, restored.sha);
  const backup = await backupHarness(root, BACKUP_LABELS.restore, { now, signal: options.signal });
  const store = new HarnessStore(root);
  await removeState(store, { keepSentFiles: true });
  await writeFiles(store.dir, files);
  await store.writeProjectRecord();
  return { backup, restored };
}

/**
 * Backs up the state folder and removes it, so the project opens as one LarkCode hasn't set up yet. The project's own
 * files are left as they are.
 */
export async function resetHarness(projectRoot: string, options: RecoveryOptions = {}): Promise<HarnessBackup> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const backup = await backupHarness(root, BACKUP_LABELS.reset, { now, signal: options.signal });
  await removeState(new HarnessStore(root), { keepSentFiles: false });
  return backup;
}

/** One sentence that tells the user where a recovery left the old files and how to look at them. */
export function describeBackup(backup: HarnessBackup): string {
  if (backup.kind === "folder") return t`The old files are saved in ${backup.location}.`;
  return t`The old files are saved in the checkpoint ${backup.location}; see one with "git show ${backup.location}:./${HARNESS_DIR}/${HARNESS_FILES.chat}".`;
}

/**
 * Saves the state folder as it is now: as a checkpoint in a git repository (so it stays out of the project's files), or
 * as a copy beside it otherwise. `resume.json` is left out of checkpoints, which is fine: it only saves time.
 */
async function backupHarness(
  root: string,
  label: string,
  options: { now: () => Date; signal?: AbortSignal },
): Promise<HarnessBackup> {
  const stamp = timestamp(options.now());
  const git = new GitHelper(root, { signal: options.signal });
  if (await git.isRepo()) {
    const checkpoint = await git.checkpoint(`${label}-${stamp}`, `LarkCode: ${label.replaceAll("-", " ")}`);
    return { kind: "checkpoint", location: checkpoint.ref };
  }
  const { dir } = new HarnessStore(root);
  const location = `${dir}-backup-${stamp}`;
  await cp(dir, location, { recursive: true, errorOnExist: true, force: false });
  return { kind: "folder", location };
}

/** Rewrites `log.jsonl` with only its valid lines. */
async function dropBadLogLines(store: HarnessStore): Promise<void> {
  const text = await store.readText(HARNESS_FILES.log);
  const kept = parseLogLines(text).flatMap((line) => (line.ok ? [`${line.text}\n`] : []));
  await store.writeText(HARNESS_FILES.log, kept.join(""));
}

/** Moves a session that stopped while reviewing the user's edits back to the chunk's decision. */
async function backToDecision(store: HarnessStore, now: () => Date): Promise<void> {
  const cursor = await store.readCursor();
  await store.writeCursor({ ...cursor, phase: "AWAIT_DECISION", attempt: 0 });
  await store.appendLog({
    ts: now().toISOString(),
    type: "transition",
    from: cursor.phase,
    to: "AWAIT_DECISION",
    chunkId: cursor.chunkId,
  });
}

/** Whether the state in checkpoint `sha` passes `checkHarness`. */
async function isSoundAt(git: GitHelper, sha: string): Promise<boolean> {
  const files = await stateFilesAt(git, sha);
  if (!files.some((file) => file.path === HARNESS_FILES.cursor)) return false;
  const scratch = await mkdtemp(join(tmpdir(), "larkcode-restore-"));
  try {
    await writeFiles(scratch, files);
    return (await checkHarness(git.cwd, scratch)).length === 0;
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** The state files in checkpoint `sha`, with their bytes, paths relative to the state folder. */
async function stateFilesAt(git: GitHelper, sha: string): Promise<{ path: string; bytes: Buffer }[]> {
  const prefix = `${HARNESS_DIR}/`;
  const paths = (await git.listFilesAt(sha)).filter((path) => path.startsWith(prefix));
  return Promise.all(
    paths.map(async (path) => ({ path: path.slice(prefix.length), bytes: await git.readFileBytes(sha, path) })),
  );
}

async function writeFiles(dir: string, files: readonly { path: string; bytes: Uint8Array }[]): Promise<void> {
  for (const file of files) {
    const target = join(dir, ...file.path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.bytes);
  }
}

/** Empties the state folder. `keepSentFiles` leaves the files the user sent in the chat, some maybe since the backup. */
async function removeState(store: HarnessStore, options: { keepSentFiles: boolean }): Promise<void> {
  if (!options.keepSentFiles) return rm(store.dir, { recursive: true, force: true, maxRetries: 5 });
  for (const name of await readdir(store.dir)) {
    if (name === CHAT_FILES_DIR || name === ATTACHMENTS_DIR) continue;
    await rm(store.path(name), { recursive: true, force: true, maxRetries: 5 });
  }
}

/** A checkpoint for the user: its label and when it was taken, such as "chunk-001 (2026-12-15 14:08 UTC)". */
export function describeCheckpoint(checkpoint: ListedCheckpoint): string {
  return t`${checkpointLabel(checkpoint)} (${checkpoint.date.slice(0, 16).replace("T", " ")} UTC)`;
}

/** The label a checkpoint was taken with: the last part of its ref. */
export function checkpointLabel(checkpoint: ListedCheckpoint): string {
  return checkpoint.ref.slice(checkpoint.ref.lastIndexOf("/") + 1);
}

/** A compact UTC time that is valid in a ref name and a folder name, such as `20261217T075100Z`. */
function timestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

/**
 * Recovers a project whose state is broken, the way the user chose, and says what happened in notices for the
 * user: where the old files went and what to do next.
 * @throws LarkCodeError when `restore` finds no sound checkpoint.
 */
export async function recoverHarness(
  projectRoot: string,
  method: RecoveryMethod,
  options: RecoveryOptions = {},
): Promise<string[]> {
  switch (method) {
    case "repair": {
      const { backup, fixed, remaining } = await repairHarness(projectRoot, options);
      if (!backup) {
        return remaining.length === 0
          ? [t`LarkCode's files are fine; nothing needed repairing.`]
          : [t`Repair can't fix ${listFiles(remaining)}. Restore them from a checkpoint or start fresh.`];
      }
      return [
        t`Repaired ${listFiles(fixed)}.`,
        ...fixed.flatMap((problem) => (problem.repair === "back-to-decision" ? [textOf(BACK_TO_DECISION_NOTE)] : [])),
        ...(remaining.length > 0
          ? [t`${listFiles(remaining)} still need${remaining.length === 1 ? "s" : ""} a restore or a fresh start.`]
          : []),
        describeBackup(backup),
      ];
    }
    case "restore": {
      const { backup, restored } = await restoreHarness(projectRoot, options);
      return [
        t`Restored LarkCode's files from the checkpoint ${describeCheckpoint(restored)}. Your code wasn't changed: LarkCode treats what changed since then as your edits.`,
        describeBackup(backup),
      ];
    }
    case "reset": {
      const backup = await resetHarness(projectRoot, options);
      return [
        t`Removed LarkCode's files. Set the project up again to carry on; your code wasn't changed.`,
        describeBackup(backup),
      ];
    }
  }
}

const BACK_TO_DECISION_NOTE = msg(
  "LarkCode had stopped while it reviewed your edits, so the chunk is back at its decision: approve it again to review them.",
);

/** The files of `problems`, each once, for a sentence: "chat.json and log.jsonl". */
function listFiles(problems: readonly HarnessProblem[]): string {
  const files = [...new Set(problems.map((problem) => problem.file))];
  if (files.length <= 1) return files.join("");
  return t`${files.slice(0, -1).join(", ")} and ${files.at(-1)}`;
}
