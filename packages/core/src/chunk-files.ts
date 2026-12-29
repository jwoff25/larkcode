import { fillEnvValues, isEnvFile, readUserFile, rememberEnvValues } from "./env-files.js";
import { LarkCodeError } from "./errors.js";
import { isGeneratedPath } from "./generated-files.js";
import type { GitHelper } from "./git.js";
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
 * neither, without writing anything, or undefined once every file is written.
 */
export async function applyChunk(root: string, git: GitHelper, chunk: ChangeSet): Promise<string | undefined> {
  const targets = await chunkFileStates(git, chunk);
  const conflict = targets.find((t) => t.current !== t.before && t.current !== t.after);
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
 * "refuse".
 */
export async function unapplyChunk(
  root: string,
  git: GitHelper,
  chunk: ChangeSet & { id: string },
  onEdits: "refuse" | "discard",
  action: "back" | "reject" | "fix" = "back",
): Promise<string[]> {
  const targets = await chunkFileStates(git, chunk);
  // A file still at its base contents was never written (an interrupted run), so it is safe too.
  // Nor is a lockfile that running the project rewrote: installing again brings it back.
  const edited = targets
    .filter((t) => t.current !== t.after && t.current !== t.before && !isGeneratedPath(t.file))
    .map((t) => t.file);
  if (edited.length > 0 && onEdits === "refuse" && action === "fix") {
    throw new LarkCodeError(
      `You've changed ${edited.join(", ")} since this chunk was presented, and fixing it means writing the chunk ` +
        "again from before your changes. Undo your changes to those files first, or approve the chunk to keep them.",
    );
  }
  if (edited.length > 0 && onEdits === "refuse") {
    throw new LarkCodeError(
      `You've changed ${edited.join(", ")} since this chunk was presented, and ${action === "back" ? "going back" : "rejecting it"} would undo those changes. ` +
        `Approve the chunk to keep them, or add --discard-edits (as in "larkcode ${action} --discard-edits") to lose them.`,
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
 * left half-changed.
 */
export async function takeBackWrittenFiles(root: string, git: GitHelper, chunk: ChangeSet): Promise<void> {
  const targets = await chunkFileStates(git, chunk);
  for (const target of targets) {
    if (target.current !== target.after || target.after === target.before) continue;
    await restoreFile(root, git, { file: target.file, sha: chunk.baseSha, exists: target.before !== undefined });
  }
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
