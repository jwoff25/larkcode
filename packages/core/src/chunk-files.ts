import { t } from "@larkcode/i18n";
import type { PlanChunk } from "@larkcode/schema";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { fillEnvValues, isEnvFile, readUserFile, rememberEnvValues } from "./env-files.js";
import { LarkCodeError } from "./errors.js";
import { isGeneratedPath } from "./generated-files.js";
import type { Checkpoint, GitHelper } from "./git.js";
import { assertWritable, removeProjectFile, writeProjectFile } from "./project-files.js";

/**
 * A set of file changes as two commits: a chunk, or a proposal LarkCode offers during a review. `changes` lists the
 * files that differ.
 */
export interface ChangeSet {
  baseSha: string;
  appliedSha: string;
  changes: readonly { file: string }[];
}

/**
 * One of a chunk's files, as git blob ids: in the working tree now, before the chunk and after it (undefined:
 * absent). Blob ids rather than text, so line endings git converts on checkout don't count as a change.
 */
export interface ChunkFileVersions {
  file: string;
  current: string | undefined;
  before: string | undefined;
  after: string | undefined;
}

/**
 * Every file the chunk changes, in its three versions.
 * @throws LarkCodeError when a file's path goes through a symbolic link, which git can't read and core won't write.
 */
export function chunkFileStates(git: GitHelper, chunk: ChangeSet): Promise<ChunkFileVersions[]> {
  return Promise.all(
    chunk.changes.map(async ({ file }) => {
      await assertWritable(git.cwd, file);
      const [current, before, after] = await Promise.all([
        git.workingBlobId(file),
        git.blobId(chunk.baseSha, file),
        git.blobId(chunk.appliedSha, file),
      ]);
      return { file, current, before, after };
    }),
  );
}

/**
 * Writes the chunk's files into the working tree. A file is only overwritten while it still reads as it did in the
 * base snapshot (or already as the chunk has it, after an interrupted run). Returns the first file that reads as
 * neither, without writing anything, or undefined once every file is written. `replaced` is the version this one takes
 * the place of, when that is still in the working tree (see `chunkBeingFixed`): its files may be overwritten too, and
 * those the new version leaves alone go back to how they were before the chunk.
 */
export async function applyChunk(
  root: string,
  git: GitHelper,
  chunk: ChangeSet,
  replaced?: ChangeSet,
): Promise<string | undefined> {
  const targets = await replacedFileStates(git, chunk, replaced);
  const conflict = targets.find((t) => t.current !== t.before && t.current !== t.after && !holdsReplaced(t));
  if (conflict) return conflict.file;
  for (const target of targets) {
    if (target.current === target.after) continue;
    await restoreFile(root, git, { file: target.file, sha: chunk.appliedSha, exists: target.after !== undefined });
  }
  return undefined;
}

/**
 * Puts the chunk's files back as they were in its base snapshot and returns their paths.
 * `onEdits` says what to do with a file the user has changed since: refuse (the default for `larkcode back` and
 * `larkcode reject`, named by `action` in the refusal), or
 * discard their changes.
 * @throws LarkCodeError, before changing anything, when a file no longer reads as the chunk left it and `onEdits` is
 * "refuse". `replaced` is as for `applyChunk`.
 */
export async function unapplyChunk(
  root: string,
  git: GitHelper,
  chunk: ChangeSet & { id: string },
  onEdits: "refuse" | "discard",
  action: "back" | "reject" = "back",
  replaced?: ChangeSet,
): Promise<string[]> {
  const targets = await replacedFileStates(git, chunk, replaced);
  // A file still at its base contents was never written (an interrupted run), so it is safe too.
  // Nor is a lockfile that running the project rewrote: installing again brings it back.
  const edited = targets
    .filter((t) => t.current !== t.after && t.current !== t.before && !holdsReplaced(t) && !isGeneratedPath(t.file))
    .map((t) => t.file);
  if (edited.length > 0 && onEdits === "refuse") {
    throw new LarkCodeError(
      t`You've changed ${edited.join(", ")} since this chunk was presented, and ${action === "back" ? t`going back` : t`rejecting it`} would undo those changes. Approve the chunk to keep them, or add --discard-edits (as in "larkcode ${action} --discard-edits") to lose them.`,
    );
  }
  for (const target of targets) {
    if (target.current === target.before) continue;
    await restoreFile(root, git, { file: target.file, sha: chunk.baseSha, exists: target.before !== undefined });
  }
  return targets.map((t) => t.file);
}

/**
 * Puts back, as they were before the chunk, the chunk's files that already read as the chunk has them (written by an
 * interrupted run), and leaves every other file alone. Used when the chunk can't be finished, so the project isn't
 * left half-changed. Files of the version it takes the place of (`replaced`) go back to that version.
 */
export async function takeBackWrittenFiles(
  root: string,
  git: GitHelper,
  chunk: ChangeSet,
  replaced?: ChangeSet,
): Promise<void> {
  const targets = await replacedFileStates(git, chunk, replaced);
  for (const target of targets) {
    const { blob, sha } = target.replaced ?? { blob: target.before, sha: chunk.baseSha };
    if (target.current !== target.after || target.after === blob) continue;
    await restoreFile(root, git, { file: target.file, sha, exists: blob !== undefined });
  }
}

/** One of a chunk's files, with the version it has in the chunk that is being replaced, when that one changes it. */
interface ReplacedFileVersions extends ChunkFileVersions {
  replaced?: { blob: string | undefined; sha: string };
}

/** The files of `chunk` and of the version it takes the place of. One only the old version changes is as before the chunk. */
async function replacedFileStates(
  git: GitHelper,
  chunk: ChangeSet,
  replaced: ChangeSet | undefined,
): Promise<ReplacedFileVersions[]> {
  if (replaced === undefined) return chunkFileStates(git, chunk);
  const replacedFiles = new Set(replaced.changes.map(({ file }) => file));
  const files = new Set([...chunk.changes.map(({ file }) => file), ...replacedFiles]);
  const states = await chunkFileStates(git, { ...chunk, changes: [...files].map((file) => ({ file })) });
  return Promise.all(
    states.map(async (state) =>
      replacedFiles.has(state.file)
        ? {
            ...state,
            replaced: { blob: await git.blobId(replaced.appliedSha, state.file), sha: replaced.appliedSha },
          }
        : state,
    ),
  );
}

/** Whether the file reads as the replaced version left it, or is a lockfile or the like that running that one rewrote. */
function holdsReplaced({ file, current, replaced }: ReplacedFileVersions): boolean {
  return replaced !== undefined && (current === replaced.blob || isGeneratedPath(file));
}

/**
 * The version of `planChunk` the user sent back to be fixed, which stays in their files until the fix takes its place;
 * undefined when its newest attempt isn't a fix.
 */
export async function chunkBeingFixed(git: GitHelper, planChunk: PlanChunk): Promise<ChangeSet | undefined> {
  const attempt = planChunk.attempts.at(-1);
  if (attempt?.kind !== "fix" || attempt.sha === undefined) return undefined;
  const { sha: appliedSha } = attempt;
  const baseSha = `${appliedSha}^`;
  const files = await git.changedFiles(baseSha, appliedSha, PROJECT_PATHSPEC);
  return { baseSha, appliedSha, changes: files.map((file) => ({ file })) };
}

/**
 * Makes sure the chunk's files read as the user was shown them, as its fix takes their place, and returns their paths.
 * With `onEdits` "discard", files the user changed since are put back to that.
 * @throws LarkCodeError, before changing anything, when the user changed one and `onEdits` is "refuse".
 */
export async function keepShownFiles(
  root: string,
  git: GitHelper,
  chunk: ChangeSet,
  onEdits: "refuse" | "discard",
): Promise<string[]> {
  const targets = await chunkFileStates(git, chunk);
  const edited = editedSinceShown(targets);
  if (edited.length > 0 && onEdits === "refuse") {
    throw editedWhileFixing(edited, t`Undo your changes to those files first, or approve the chunk to keep them.`);
  }
  for (const { file, after } of targets.filter((target) => edited.includes(target.file))) {
    await restoreFile(root, git, { file, sha: chunk.appliedSha, exists: after !== undefined });
  }
  return targets.map((target) => target.file);
}

/**
 * `checkpoint` as the project would be without `shown`, the chunk being fixed: the fix is written on that, while the
 * chunk itself stays in the working tree. The checkpoint's ref is moved to it.
 * @throws LarkCodeError when the user changed one of the chunk's files since they sent it back.
 */
export async function checkpointWithout(git: GitHelper, checkpoint: Checkpoint, shown: ChangeSet): Promise<Checkpoint> {
  const targets = await chunkFileStates(git, shown);
  const edited = editedSinceShown(targets);
  if (edited.length > 0) {
    throw editedWhileFixing(edited, t`Undo your changes to those files, then have the chunk written again.`);
  }
  const applied = targets.filter((target) => target.current !== target.before);
  if (applied.length === 0) return checkpoint;
  const before = await Promise.all(
    applied.map(async ({ file }) => ({ path: file, content: await git.tryShowFile(shown.baseSha, file) })),
  );
  const sha = await git.commitFiles({
    base: checkpoint.sha,
    files: before.flatMap(({ path, content }) => (content === undefined ? [] : [{ path, content }])),
    deleted: before.filter(({ content }) => content === undefined).map(({ path }) => path),
    message: "LarkCode: before the chunk being fixed",
  });
  await git.updateRef(checkpoint.ref, sha);
  return { ...checkpoint, sha };
}

/** The files the user changed since the chunk was shown. A lockfile that running the project rewrote doesn't count. */
function editedSinceShown(targets: readonly ChunkFileVersions[]): string[] {
  return targets
    .filter((t) => t.current !== t.after && t.current !== t.before && !isGeneratedPath(t.file))
    .map((t) => t.file);
}

function editedWhileFixing(files: readonly string[], advice: string): LarkCodeError {
  return new LarkCodeError(
    t`You've changed ${files.join(", ")} since this chunk was presented, and the fixed version would overwrite your changes. ${advice}`,
  );
}

/**
 * Makes the working-tree file read as it does in commit `sha`, or removes it when it doesn't exist there. An env file
 * is stored with its values hidden, so the user's values go back in as it is written (`fillEnvValues`).
 */
async function restoreFile(
  root: string,
  git: GitHelper,
  target: { file: string; sha: string; exists: boolean },
): Promise<void> {
  if (!target.exists) {
    await removeProjectFile(root, target.file);
    return;
  }
  if (!isEnvFile(target.file)) {
    await writeProjectFile(root, target.file, await git.readFileBytes(target.sha, target.file));
    return;
  }
  const content = await git.showFile(target.sha, target.file);
  await writeProjectFile(root, target.file, fillEnvValues(content, await readUserFile(root, target.file)));
  await rememberEnvValues(root, target.file, content);
}
