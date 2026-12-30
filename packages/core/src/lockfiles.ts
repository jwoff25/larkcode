import { basename } from "node:path";
import type { Command } from "@larkcode/schema";
import type { CheckWorktree } from "./checks.js";
import { isDependencyFileForAnyChunk } from "./chunk-code.js";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { isLockfile } from "./generated-files.js";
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

/**
 * `verify`, starting with the install the user has to run when the chunk changes the project's packages. LarkCode
 * installs them in its own copy only, so the project would go on with the old ones, and nothing said so.
 */
export async function withInstallStep(
  git: Pick<GitHelper, "tryShowFile">,
  verify: string,
  { baseSha, sha, paths, setup }: { baseSha: string; sha: string; paths: readonly string[]; setup?: Command },
): Promise<string> {
  if (!(await changesPackages(git, { baseSha, sha, paths }))) return verify;
  const how =
    setup === undefined ? "Install the project's packages again" : `Run \`${setup.join(" ")}\` in the project`;
  return `${how} first: this chunk changes its packages.\n\n${verify}`;
}

async function changesPackages(
  git: Pick<GitHelper, "tryShowFile">,
  { baseSha, sha, paths }: { baseSha: string; sha: string; paths: readonly string[] },
): Promise<boolean> {
  if (paths.some(isLockfile)) return true;
  for (const path of paths.filter(isDependencyFileForAnyChunk)) {
    // package.json holds much more than packages, such as scripts.
    if (basename(path) !== "package.json") return true;
    const [before, after] = await Promise.all([git.tryShowFile(baseSha, path), git.tryShowFile(sha, path)]);
    if (packagesOf(before) !== packagesOf(after)) return true;
  }
  return false;
}

/** The packages a package.json asks for, as text to compare. */
function packagesOf(manifest: string | undefined): string {
  if (manifest === undefined) return "";
  try {
    const { dependencies, devDependencies, optionalDependencies, overrides } = JSON.parse(manifest);
    return JSON.stringify([dependencies, devDependencies, optionalDependencies, overrides]);
  } catch {
    return manifest;
  }
}
