import type { CheckWorktree } from "./checks.js";
import { isDependencyFileForAnyChunk } from "./chunk-code.js";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import type { GitHelper } from "./git.js";

/**
 * A chunk's commit with the project's lockfiles brought in line with the dependencies it changes, as installing them in
 * the check worktree left them; `sha` itself when there is nothing to change. A model can't write a lockfile, and
 * without this `npm ci` failed on the project after every chunk that added a package.
 */
export async function withLockfiles(
  git: GitHelper,
  worktree: CheckWorktree,
  { baseSha, sha }: { baseSha: string; sha: string },
): Promise<string> {
  const changed = await git.changedFiles(baseSha, sha, PROJECT_PATHSPEC);
  if (!changed.some(isDependencyFileForAnyChunk)) return sha;
  const files = await worktree.updatedLockfiles(sha);
  if (files.length === 0) return sha;
  return git.commitFiles({ base: sha, parent: baseSha, files, message: "LarkCode: chunk with its lockfiles" });
}
