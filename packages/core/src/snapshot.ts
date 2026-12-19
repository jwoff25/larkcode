import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { hasErrorCode } from "./errors.js";
import { isGeneratedFile } from "./generated-files.js";
import type { GitHelper } from "./git.js";
import { HARNESS_DIR } from "./store.js";

/** Files larger than this are listed but their contents are left out of prompts. */
export const MAX_SNAPSHOT_FILE_BYTES = 50_000;

/** Total contents budget for a snapshot; files past it are listed only. */
export const MAX_SNAPSHOT_TOTAL_BYTES = 200_000;

/** What the planner sees of the existing project: every path, and the text of the files that fit the budget. */
export interface ProjectSnapshot {
  /** Project-relative POSIX paths, sorted. */
  readonly paths: readonly string[];
  readonly files: readonly { path: string; content: string }[];
  /** Paths whose contents were left out (binary, too large, or over the total budget). */
  readonly omitted: readonly string[];
  /**
   * Generated files (lockfiles, minified code, build output; see `isGeneratedFile`) whose contents were left out on
   * purpose. Unlike `omitted`, nothing in them is worth looking up, so they don't make a role explore.
   */
  readonly generated?: readonly string[];
}

/**
 * The one env file that is not private: it lists a project's key names without values, is committed (the project's
 * `.gitignore` keeps it visible, see `ensureGitignore`), and a plan that adds a setting usually documents it there.
 */
export const ENV_EXAMPLE_FILE = ".env.example";

/**
 * Paths that never go into a prompt and that core never writes: LarkCode's own state, anything inside a `.git` folder
 * at any depth (a nested repository's hooks would run code), and files that commonly hold secrets (`.env` and
 * `.env.*`, except `.env.example`). Compared case-insensitively, since macOS and Windows file systems are.
 */
export function isPrivatePath(path: string): boolean {
  const parts = path.toLowerCase().split("/");
  const name = parts.at(-1) ?? "";
  const isEnvFile = (name === ".env" || name.startsWith(".env.")) && name !== ENV_EXAMPLE_FILE;
  return parts[0] === HARNESS_DIR || parts.includes(".git") || isEnvFile;
}

/** Reads one project file's text, or returns undefined when it no longer exists. */
export type FileReader = (path: string) => Promise<string | undefined>;

/** A `FileReader` for the working tree under `root`. A folder, such as a nested repository or submodule, reads as missing. */
export function workingTreeReader(root: string): FileReader {
  return async (path) => {
    try {
      return await readFile(join(root, ...path.split("/")), "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "EISDIR")) return undefined;
      throw err;
    }
  };
}

/**
 * Reads the project's text files for a prompt. `paths` comes from git (tracked plus untracked, minus ignored), so
 * dependencies and build output stay out.
 */
export async function readProjectSnapshot(paths: readonly string[], read: FileReader): Promise<ProjectSnapshot> {
  const visible = paths.filter((p) => !isPrivatePath(p)).sort();
  const present: string[] = [];
  const files: { path: string; content: string }[] = [];
  const omitted: string[] = [];
  const generated: string[] = [];
  let total = 0;
  for (const path of visible) {
    const content = await read(path);
    if (content === undefined) continue; // tracked by git but deleted from the working tree
    present.push(path);
    if (isGeneratedFile(path, content)) {
      generated.push(path);
      continue;
    }
    const size = Buffer.byteLength(content);
    if (size > MAX_SNAPSHOT_FILE_BYTES || total + size > MAX_SNAPSHOT_TOTAL_BYTES || content.includes("\0")) {
      omitted.push(path);
      continue;
    }
    total += size;
    files.push({ path, content });
  }
  return { paths: present, files, omitted, ...(generated.length > 0 ? { generated } : {}) };
}

/** The project's text files as committed in `sha`, for a prompt (see `readProjectSnapshot`). */
export async function snapshotAt(
  git: Pick<GitHelper, "listFilesAt" | "showFile">,
  sha: string,
): Promise<ProjectSnapshot> {
  return readProjectSnapshot(await git.listFilesAt(sha), (path) => git.showFile(sha, path));
}

/** The snapshot as prompt text: a file list, then each file's contents between markers. */
export function renderSnapshot(snapshot: ProjectSnapshot): string {
  if (snapshot.paths.length === 0) return "The project is empty: no files yet.";
  const sections = [`Project files (${snapshot.paths.length}):\n${snapshot.paths.join("\n")}`];
  for (const file of snapshot.files) sections.push(renderFile(file.path, file.content));
  if (snapshot.omitted.length > 0) {
    sections.push(`Contents not shown (binary or too large): ${snapshot.omitted.join(", ")}`);
  }
  if (snapshot.generated && snapshot.generated.length > 0) {
    sections.push(
      `Generated, contents not shown (lockfiles, minified code, build output): ${snapshot.generated.join(", ")}`,
    );
  }
  return sections.join("\n\n");
}

/** One file as prompt text, between markers that are unlikely to appear in code. */
export function renderFile(path: string, content: string): string {
  return `<file path="${path}">\n${content}\n</file>`;
}
