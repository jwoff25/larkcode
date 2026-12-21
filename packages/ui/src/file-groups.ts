import type { UnitTest } from "@larkcode/schema";
import { fileKind } from "@larkcode/schema";

/** One part of the project a chunk touches: a folder, and the chunk's files that live in it or test it. */
export interface FileGroup {
  /** The folder, less the folders every group shares ("" only for the project root). */
  label: string;
  /** The folder's full path from the project root ("" for the root). */
  folder: string;
  files: GroupedFile[];
}

export interface GroupedFile {
  path: string;
  /** The file's name with its folder left off, since the group says the folder. */
  name: string;
  /** Set for a test file that sits apart from the code it checks, so its tab can still say where it lives. */
  from?: string;
}

/** Folder names that only say "tests live here", so they're dropped when matching a test to the code it checks. */
const TEST_FOLDERS = new Set(["test", "tests", "__tests__", "spec", "specs", "__test__"]);

/**
 * Groups a chunk's changed files by the part of the project they affect: one group per folder, in the order the chunk
 * first touches each, with each name shown once on the group instead of on every file. A test file joins the group of the
 * code it checks, which the chunk's unit tests say or, failing that, a code folder its own folder mirrors
 * (`src/test/realtime` checks `src/lib/realtime`), so code and its tests read as one piece of work.
 */
export function groupChangedFiles(paths: readonly string[], unitTests: readonly UnitTest[] = []): FileGroup[] {
  const codeFolders = unique(paths.filter((p) => fileKind(p) !== "test").map(folderOf));
  const home = (path: string): string => {
    const folder = folderOf(path);
    if (fileKind(path) !== "test") return folder;
    const covered = unitTests.filter((t) => t.file === path).map((t) => folderOf(t.covers.file));
    const checked = covered.find((f) => codeFolders.includes(f));
    if (checked !== undefined) return checked;
    return codeFolders.includes(folder) ? folder : (mirroredFolder(folder, codeFolders) ?? folder);
  };

  const byFolder = new Map<string, string[]>();
  for (const path of paths) {
    const folder = home(path);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), path]);
  }
  // A group in the shared folder itself keeps that folder's name, so no label is ever empty but the root's.
  let shared = sharedFolder([...byFolder.keys()]);
  if (byFolder.has(shared)) shared = folderOf(shared);
  return [...byFolder].map(([folder, files]) => ({
    folder,
    label: folder.slice(shared.length).replace(/^\//, ""),
    // Code first, then its tests, so a group reads as "this, and what checks it".
    files: [...files.filter((f) => fileKind(f) !== "test"), ...files.filter((f) => fileKind(f) === "test")].map(
      (path) => {
        const from = folderOf(path);
        return { path, name: nameOf(path), ...(from === folder ? {} : { from: from || "/" }) };
      },
    ),
  }));
}

/** The code folder a test folder mirrors once its test-only parts are dropped, if exactly one fits best. */
function mirroredFolder(testFolder: string, codeFolders: readonly string[]): string | undefined {
  const parts = testFolder.split("/").filter((p) => p && !TEST_FOLDERS.has(p));
  // Try the longest tail first: `test/rooms/store` prefers `lib/rooms/store` over `lib/store`.
  for (let size = parts.length; size > 0; size--) {
    const tail = `/${parts.slice(-size).join("/")}`;
    const matches = codeFolders.filter((f) => `/${f}`.endsWith(tail));
    if (matches.length === 1) return matches[0];
  }
  return undefined;
}

/** The deepest folder every one of `folders` is in ("" when they only share the root). */
function sharedFolder(folders: readonly string[]): string {
  if (folders.length < 2) return "";
  const split = folders.map((f) => (f ? f.split("/") : []));
  const common: string[] = [];
  for (let i = 0; split.every((parts) => i < parts.length && parts[i] === split[0]?.[i]); i++) {
    common.push(split[0]?.[i] ?? "");
  }
  return common.join("/");
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}
