import { readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { isBinaryContent } from "./binary-content.js";
import { isInside } from "./command-files.js";
import { hideEnvLine, hideIfEnvFile, isEnvFile, readHiddenEnvFile } from "./env-files.js";
import { hasErrorCode } from "./errors.js";
import { isGeneratedFile, isGeneratedPath } from "./generated-files.js";
import type { GitHelper } from "./git.js";
import { HARNESS_DIR } from "./store.js";

/** Files larger than this are listed but their contents are left out of prompts. */
export const MAX_SNAPSHOT_FILE_BYTES = 50_000;

/**
 * The most text one snapshot holds in memory; files past it are listed only. Far more than a prompt gets: `snapshotFor`
 * chooses from it the files a request needs.
 */
export const MAX_SNAPSHOT_TOTAL_BYTES = 5_000_000;

/** The existing project: every path, and the text of its files, or of those a prompt shows (see `snapshotFor`). */
export interface ProjectSnapshot {
  /** Project-relative POSIX paths, sorted. */
  readonly paths: readonly string[];
  readonly files: readonly { path: string; content: string }[];
  /** Paths whose contents were left out (binary, too large, or not needed for the request). */
  readonly omitted: readonly string[];
  /**
   * Generated files (lockfiles, minified code, build output; see `isGeneratedFile`) whose contents were left out on
   * purpose. Unlike `omitted`, nothing in them is worth looking up, so they don't make a role explore.
   */
  readonly generated?: readonly string[];
  /** What prompts list in place of `paths` when that list is too long: folders with their file counts (see `focusSnapshot`). */
  readonly listing?: readonly string[];
}

/**
 * Paths that never go into a prompt and that core never writes: LarkCode's own state and anything inside a `.git`
 * folder at any depth (a nested repository's hooks would run code). Env files are not private: models see and write
 * them with their values hidden (see env-files.ts). Compared case-insensitively, since macOS and Windows file systems
 * are.
 */
export function isPrivatePath(path: string): boolean {
  const parts = path.toLowerCase().split("/");
  return parts[0] === HARNESS_DIR || parts.includes(".git");
}

/** Reads one project file's text, or returns undefined when it no longer exists. */
export type FileReader = (path: string) => Promise<string | undefined>;

/**
 * A `FileReader` for the working tree under `root`. A folder, such as a nested repository or submodule, reads as
 * missing, and so does a link out of the project or to a private file: a cloned project could point one at the user's
 * own files. An env file reads with its values hidden (`hideEnvValues`), as everywhere outside the user's own files; one
 * that links out of the project, as some setups share one, shows its settings and nothing else.
 */
export function workingTreeReader(root: string): FileReader {
  return async (path) => {
    try {
      const [realRoot, real] = await Promise.all([realpath(root), realpath(join(root, ...path.split("/")))]);
      const target = relative(realRoot, real).split(sep).join("/");
      const isOutside = !isInside(realRoot, real);
      if (isEnvFile(path)) {
        const text = await readHiddenEnvFile(root, path);
        return isOutside ? onlySettings(text) : text;
      }
      if (isOutside || isPrivatePath(target)) return undefined;
      if (isEnvFile(target)) return await readHiddenEnvFile(root, target);
      return await readFile(real, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "EISDIR")) return undefined;
      throw err;
    }
  };
}

/** The lines of a hidden env file that are settings or comments, since a file outside the project may be anything. */
function onlySettings(text: string | undefined): string | undefined {
  return text
    ?.split("\n")
    .filter((line) => hideEnvLine(line) !== undefined)
    .join("\n");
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
    if (size > MAX_SNAPSHOT_FILE_BYTES || total + size > MAX_SNAPSHOT_TOTAL_BYTES || isBinaryContent(content)) {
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
  git: Pick<GitHelper, "cwd" | "listFilesAt" | "showFile">,
  sha: string,
): Promise<ProjectSnapshot> {
  return readProjectSnapshot(await git.listFilesAt(sha), async (path) =>
    hideIfEnvFile(git.cwd, path, await git.showFile(sha, path)),
  );
}

/** Says that files are missing from a prompt without naming them again: they are in its file list. */
const OTHER_FILES_NOTE =
  "Only the files that looked relevant are shown. The project's other files exist, but their contents aren't here: " +
  "list, search or read them when you need one, and don't guess what is in them.";

/**
 * The snapshot as prompt text: a file list, then each file's contents between markers (as `renderContent` writes them).
 */
export function renderSnapshot(
  snapshot: ProjectSnapshot,
  renderContent: (path: string, content: string) => string = renderFile,
): string {
  if (snapshot.paths.length === 0) return "The project is empty: no files yet.";
  const { listing } = snapshot;
  const sections = [`Project files (${snapshot.paths.length}):\n${(listing ?? snapshot.paths).join("\n")}`];
  for (const file of snapshot.files) sections.push(renderContent(file.path, file.content));
  if (listing || snapshot.omitted.length > 0) sections.push(OTHER_FILES_NOTE);
  // Naming every file here would undo what the shorter list saves.
  if (listing) return sections.join("\n\n");
  if (snapshot.generated && snapshot.generated.length > 0) {
    sections.push(
      `Generated, contents not shown (lockfiles, minified code, build output): ${snapshot.generated.join(", ")}`,
    );
  }
  return sections.join("\n\n");
}

/** A file a chunk may change, as it is now. One that a tool writes, such as a lockfile, is named without its contents. */
export function renderCurrentFile(path: string, content: string): string {
  if (isGeneratedPath(path))
    return `${path} exists. A tool writes it, so its contents aren't shown: never write it yourself.`;
  return `Now:\n${renderFile(path, content)}`;
}

/** One file as prompt text, between markers that are unlikely to appear in code. */
export function renderFile(path: string, content: string): string {
  return `<file path="${path}">\n${content}\n</file>`;
}
