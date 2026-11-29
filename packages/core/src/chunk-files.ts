import type { Chunk } from "@stepwise/schema";
import { StepwiseError } from "./errors.js";
import type { GitHelper } from "./git.js";
import { removeProjectFile, writeProjectFile } from "./project-files.js";
import { workingTreeReader } from "./snapshot.js";

/** One of a chunk's files: as it reads in the working tree now, before the chunk, and after it (undefined: absent). */
export interface ChunkFileVersions {
  file: string;
  current: string | undefined;
  before: string | undefined;
  after: string | undefined;
}

/** Every file the chunk changes, in its three versions. */
export function chunkFileStates(root: string, git: GitHelper, chunk: Chunk): Promise<ChunkFileVersions[]> {
  const read = workingTreeReader(root);
  return Promise.all(
    chunk.changes.map(async ({ file }) => ({
      file,
      current: await read(file),
      before: await git.tryShowFile(chunk.baseSha, file),
      after: await git.tryShowFile(chunk.appliedSha, file),
    })),
  );
}

/**
 * Writes the chunk's files into the working tree. A file is only overwritten while it still reads as it did in the
 * base snapshot (or already as the chunk has it, after an interrupted run). Returns the first file that reads as
 * neither, without writing anything, or undefined once every file is written.
 */
export async function applyChunk(root: string, git: GitHelper, chunk: Chunk): Promise<string | undefined> {
  const targets = await chunkFileStates(root, git, chunk);
  const conflict = targets.find((t) => t.current !== t.before && t.current !== t.after);
  if (conflict) return conflict.file;
  for (const target of targets) {
    if (target.current === target.after) continue;
    if (target.after === undefined) await removeProjectFile(root, target.file);
    else await writeProjectFile(root, target.file, target.after);
  }
  return undefined;
}

/**
 * Puts the chunk's files back as they were in its base snapshot and returns their paths.
 * @throws StepwiseError, before changing anything, when a file no longer reads as the chunk left it and
 * `discardEdits` is false.
 */
export async function unapplyChunk(
  root: string,
  git: GitHelper,
  chunk: Chunk,
  discardEdits: boolean,
): Promise<string[]> {
  const targets = await chunkFileStates(root, git, chunk);
  // A file still at its base contents was never written (an interrupted run), so it is safe too.
  const edited = targets.filter((t) => t.current !== t.after && t.current !== t.before).map((t) => t.file);
  if (edited.length > 0 && !discardEdits) {
    throw new StepwiseError(
      `You've changed ${edited.join(", ")} since chunk ${chunk.id} was presented, and going back would undo those changes. ` +
        'Approve the chunk to keep them, or run "stepwise back --discard-edits" to lose them.',
    );
  }
  for (const target of targets) {
    if (target.current === target.before) continue;
    if (target.before === undefined) await removeProjectFile(root, target.file);
    else await writeProjectFile(root, target.file, target.before);
  }
  return targets.map((t) => t.file);
}
