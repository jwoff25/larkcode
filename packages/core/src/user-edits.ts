import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { isGeneratedPath } from "./generated-files.js";
import type { GitHelper } from "./git.js";

/**
 * Whether the project's own code differs between two commits, within `pathspec` if given. Files a tool
 * writes don't count (see `isGeneratedPath`): running `npm install` or starting a dev server to try a chunk rewrites a
 * lockfile or `next-env.d.ts`, which is no edit to review and no reason to write the next chunk again.
 */
export async function hasUserEdits(
  git: GitHelper,
  from: string,
  to: string,
  pathspec: readonly string[] = PROJECT_PATHSPEC,
): Promise<boolean> {
  const changed = await git.changedFiles(from, to, pathspec);
  return changed.some((path) => !isGeneratedPath(path));
}
