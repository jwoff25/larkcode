import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { hasErrorCode } from "./errors.js";
import { userConfigDir } from "./user-config.js";

/** Longest part of a state folder's name taken from the project's own name. */
const MAX_NAME_LENGTH = 40;

/** Characters of the path's SHA-256 in a state folder's name: enough that two projects never share one. */
const HASH_LENGTH = 16;

/** The folder that holds every project's state folder: `projects` in the user's LarkCode folder (see `userConfigDir`). */
export function projectsDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return join(resolve(userConfigDir(env)), "projects");
}

/**
 * Where LarkCode keeps its files for the project at `projectRoot`: outside the project, in a folder of `projectsDir`
 * named after the project and a hash of its real path, such as `my-app-3f2a9c0d1b7e4a55`. The same project reached
 * through a symbolic link, or typed in another case where the file system ignores it, gets the same folder.
 *
 * The Claude Code plugin's hook works this name out too (`larkcode-hook.mjs`); change them together.
 */
export function projectStateDir(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const real = realPathOfNearest(resolve(projectRoot));
  const hash = createHash("sha256").update(real).digest("hex").slice(0, HASH_LENGTH);
  const name = basename(real)
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, MAX_NAME_LENGTH)
    .replace(/-+$/, "");
  return join(projectsDir(env), `${name || "project"}-${hash}`);
}

/** `path` with its longest existing prefix resolved to its real path, and the missing rest appended unchanged. */
export function realPathOfNearest(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT") && !hasErrorCode(err, "ENOTDIR")) throw err;
    const parent = dirname(path);
    return parent === path ? path : join(realPathOfNearest(parent), basename(path));
  }
}
