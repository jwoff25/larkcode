import type { Stats } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { MarginNote } from "@larkcode/schema";
import { isBinaryContent } from "./binary-content.js";
import { hideIfEnvFile } from "./env-files.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { fileContentHash } from "./file-summaries.js";
import { GitHelper } from "./git.js";
import { liveNotes } from "./margin-notes.js";
import { isPrivatePath, workingTreeReader } from "./snapshot.js";
import { HarnessStore } from "./store.js";

/** Files larger than this are listed in the code browser, but their text isn't shown. */
export const MAX_BROWSE_FILE_BYTES = 1_000_000;

/** A file the code browser lists, with how many margin notes apply to it now. */
export interface BrowsableFile {
  path: string;
  noteCount: number;
}

/** One file as the code browser shows it. */
export interface BrowsedFile {
  path: string;
  /** The file's text, or null when it is binary or too large to show. */
  content: string | null;
  /** The margin notes that still apply to it, each at the lines it is on now. */
  notes: MarginNote[];
  /** What the file is and does, from the last approved chunk that changed it; null when no chunk has. */
  summary: BrowsedFileSummary | null;
}

/** A saved file summary, and whether the file still reads as it did when it was written. */
export interface BrowsedFileSummary {
  text: string;
  isCurrent: boolean;
}

/**
 * The project's files for the code browser: what git sees (tracked plus untracked, minus ignored) that is on disk,
 * without LarkCode's own state or files that commonly hold secrets. Sorted by path.
 */
export async function listBrowsableFiles(
  projectRoot: string,
  options: { signal?: AbortSignal } = {},
): Promise<BrowsableFile[]> {
  const root = resolve(projectRoot);
  const paths = await browsablePaths(root, options.signal);
  const { notes } = await new HarnessStore(root).readMarginNotes();
  const counts = new Map<string, number>();
  for (const note of await liveNotes(notes, workingTreeReader(root))) {
    counts.set(note.file, (counts.get(note.file) ?? 0) + 1);
  }
  return paths.map((path) => ({ path, noteCount: counts.get(path) ?? 0 }));
}

/**
 * One file for the code browser, with its margin notes. Only files `listBrowsableFiles` lists can be read, so a
 * client can't read LarkCode's state or anything outside the project, and env files show with their values hidden.
 * @throws LarkCodeError when the code browser doesn't list `path`.
 */
export async function readBrowsableFile(
  projectRoot: string,
  path: string,
  options: { signal?: AbortSignal } = {},
): Promise<BrowsedFile> {
  const root = resolve(projectRoot);
  const absolute = join(root, ...path.split("/"));
  const listed =
    !isPrivatePath(path) && (await new GitHelper(root, { signal: options.signal }).listFiles()).includes(path);
  // lstat: a symbolic link could point outside the project, so links are never shown.
  const info = listed ? await lstatOrUndefined(absolute) : undefined;
  if (!info?.isFile()) throw new LarkCodeError(t`${path} isn't a project file LarkCode can show.`);
  if (info.size > MAX_BROWSE_FILE_BYTES) return { path, content: null, notes: [], summary: null };
  // Hidden here too: what the user selects in the Code panel can go to a model.
  const content = await hideIfEnvFile(root, path, await readFile(absolute, "utf8"));
  if (isBinaryContent(content)) return { path, content: null, notes: [], summary: null };
  const store = new HarnessStore(root);
  const [{ notes }, summaries] = await Promise.all([store.readMarginNotes(), store.readFileSummaries()]);
  const saved = summaries.files.find((s) => s.file === path);
  const live = await liveNotes(
    notes.filter((n) => n.file === path),
    async () => content,
  );
  return {
    path,
    content,
    notes: live,
    summary: saved ? { text: saved.summary, isCurrent: saved.contentHash === fileContentHash(content) } : null,
  };
}

async function browsablePaths(root: string, signal: AbortSignal | undefined): Promise<string[]> {
  const listed = (await new GitHelper(root, { signal }).listFiles()).filter((p) => !isPrivatePath(p));
  const present = await Promise.all(
    listed.map(async (path) => ((await lstatOrUndefined(join(root, ...path.split("/"))))?.isFile() ? path : undefined)),
  );
  return present.filter((p): p is string => p !== undefined).sort();
}

/** The entry itself (a link is not followed), or undefined when nothing is there. */
async function lstatOrUndefined(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return undefined;
    throw err;
  }
}
