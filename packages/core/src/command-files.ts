import { readdir } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, relative, sep } from "node:path";
import { filesOnlyRead } from "./command-reads.js";
import { isEnvFile } from "./env-files.js";
import { hasErrorCode } from "./errors.js";
import { realPathOfNearest } from "./state-dir.js";

/** A command and the folder it runs in. */
export interface CommandRun {
  cwd: string;
  /** The program and its arguments. */
  command: readonly string[];
}

/** Read-only commands that print what is in the files they are given. */
const PRINTING_COMMANDS: readonly string[] = ["cat", "head", "tail", "grep"];

/** Most files and folders `searchReach` looks at before it gives up and has the user asked. */
const MAX_SEARCHED_ENTRIES = 300_000;

/** How many folders `searchReach` lists at once. */
const FOLDERS_AT_ONCE = 32;

/** True when `path` is `folder` or inside it. */
export function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/**
 * The arguments of a read-only command that name files, as written: what follows an option's `=` counts, and
 * `grep`'s pattern doesn't. When it can't be told, an argument counts as a file.
 */
export function fileArguments([program, ...args]: readonly string[]): string[] {
  const end = args.indexOf("--");
  const before = end === -1 ? args : args.slice(0, end);
  const after = end === -1 ? [] : args.slice(end + 1);
  const isGrep = program === "grep";
  const grepOptions = isGrep ? before.map(grepOption) : [];
  const files = [
    ...before.flatMap((arg, i) => {
      if (!arg.startsWith("-") || arg === "-") return [arg];
      return arg.startsWith("--") && arg.includes("=")
        ? [arg.slice(arg.indexOf("=") + 1)]
        : [grepOptions[i]?.file ?? ""];
    }),
  ];
  const isPatternAnOption = grepOptions.some((option) => option.givesPattern);
  if (!isGrep || isPatternAnOption) return [...files, ...after].filter((file) => file !== "");
  // The first argument that is no option is the pattern (or, more safely, the value of an option before it).
  const pattern = before.findIndex((arg) => !arg.startsWith("-") || arg === "-");
  const rest = pattern === -1 ? [...files, ...after.slice(1)] : [...files.toSpliced(pattern, 1), ...after];
  return rest.filter((file) => file !== "");
}

/** What a `grep` option says about files: whether it gives the pattern, and the file attached to `-f`. */
function grepOption(arg: string): { givesPattern: boolean; file?: string } {
  if (arg.startsWith("--")) return { givesPattern: /^--(?:reg|file(?:=|$))/.test(arg) };
  // In a group such as `-rnf`, the first letter that takes a value ends the group.
  const match = /^-[^efABCmdD]*([ef])(.*)$/s.exec(arg);
  if (!match) return { givesPattern: false };
  return { givesPattern: true, ...(match[1] === "f" && match[2] ? { file: match[2] } : {}) };
}

/**
 * Where `path`, as an argument of a command in `cwd`, really leads: links are followed one by one, as the system does,
 * so `link/../x` is next to where the link goes. Undefined when it can't be told, such as links that go round.
 */
export function realTarget(cwd: string, path: string): string | undefined {
  try {
    const { root } = isAbsolute(path) ? parse(path) : { root: "" };
    let current = root || realPathOfNearest(cwd);
    for (const part of path.slice(root.length).split(sep === "\\" ? /[\\/]/ : "/")) {
      if (part === "" || part === ".") continue;
      current = part === ".." ? dirname(realPathOfNearest(current)) : join(current, part);
    }
    return realPathOfNearest(current);
  } catch {
    // Not an error to report: the caller asks the user about a path it can't follow.
    return undefined;
  }
}

/** Whether `path`, in the system's own form, is an env file (see `isEnvFile`). */
export function isEnvPath(path: string): boolean {
  return isEnvFile(path.split(sep).join("/"));
}

/** True when a read-only command would print an env file it names, by its own name or through a link. */
export function printsEnvFile({ cwd, command }: CommandRun): boolean {
  // `wc` and `du` print a file only when they are told to take a list of names from it.
  const isPrinting = PRINTING_COMMANDS.includes(command[0] ?? "") || command.some((arg) => arg.startsWith("--files0"));
  return isPrinting && namesEnvFile({ cwd, command });
}

/** True when a command names an env file, by its own name or through a link. */
export function namesEnvFile({ cwd, command }: CommandRun): boolean {
  return fileArguments(command).some((file) => isEnvPath(file) || isEnvPath(realTarget(cwd, file) ?? ""));
}

/** What a read-only command finds in the folders it goes through by itself. */
export interface SearchReach {
  /** The names of the env files it would print. */
  envFiles: string[];
  /** True when it follows a link out of the allowed folders, or there is too much to tell. */
  leavesFolders: boolean;
}

/**
 * Looks through the folders a recursive read-only command (`grep -r`, `ls -RL`, `du -L`) would go through, `rg` among them, which its
 * arguments don't show. `folders` are the real paths it may read. Undefined for a command that stays with what it names.
 */
export async function searchReach(
  { cwd, command }: CommandRun,
  folders: readonly string[],
  signal?: AbortSignal,
): Promise<SearchReach | undefined> {
  const [program, ...args] = command;
  const hasOption = (short: RegExp, long: RegExp) =>
    args.some((arg) => (arg.startsWith("--") ? long.test(arg) : arg.startsWith("-") && short.test(arg)));
  const isRg = program === "rg";
  const isGrep = program === "grep";
  const follows = isGrep
    ? hasOption(/[RS]/, /^--de/)
    : hasOption(/L/, /^--de/) && (program === "du" || (program === "ls" && hasOption(/R/, /^--rec/)));
  if (!follows && !isRg && !(isGrep && hasOption(/[rd]/, /^--(?:rec|di)/))) return undefined;

  const named = (isRg ? filesOnlyRead(command) : undefined) ?? fileArguments(command);
  const starts = (named.length > 0 ? named : ["."]).map((file) => realTarget(cwd, file));
  const envFiles = new Set<string>();
  const seen = new Set<string>();
  let queue = starts.filter((start) => start !== undefined);
  let entryCount = 0;
  let leavesFolders = queue.length < starts.length;
  const visit = async (folder: string): Promise<string[]> => {
    if (seen.has(folder)) return [];
    seen.add(folder);
    const inside: string[] = [];
    for (const entry of await entriesOf(folder)) {
      entryCount += 1;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) inside.push(path);
      else if (isEnvPath(entry.name)) envFiles.add(entry.name);
      if (!follows || !entry.isSymbolicLink()) continue;
      const target = realTarget(folder, entry.name);
      if (target === undefined || !folders.some((allowed) => isInside(allowed, target))) leavesFolders = true;
      else if (isEnvPath(target)) envFiles.add(entry.name);
      else inside.push(target);
    }
    return inside;
  };
  while (queue.length > 0 && !leavesFolders) {
    signal?.throwIfAborted();
    const found = await Promise.all(queue.slice(0, FOLDERS_AT_ONCE).map(visit));
    queue = [...found.flat(), ...queue.slice(FOLDERS_AT_ONCE)];
    if (entryCount > MAX_SEARCHED_ENTRIES) leavesFolders = true;
  }
  return { envFiles: isGrep || isRg ? [...envFiles].sort() : [], leavesFolders };
}

/** A folder's entries; none for a file, or for a folder the command couldn't read either. */
async function entriesOf(folder: string) {
  try {
    return await readdir(folder, { withFileTypes: true });
  } catch (err) {
    if (["ENOTDIR", "ENOENT", "EACCES", "EPERM"].some((code) => hasErrorCode(err, code))) return [];
    throw err;
  }
}

/** A recursive `grep` or an `rg` that leaves out files named `names`, whatever its own options include. */
export function withoutFiles(command: readonly string[], names: readonly string[]): string[] {
  const option = command[0] === "rg" ? "--glob=!" : "--exclude=";
  const excludes = names.map((name) => `${option}${name.replace(/[*?[\]\\]/g, "\\$&")}`);
  const end = command.indexOf("--");
  // Last, since of the options that include and exclude files the last one that matches wins.
  return end === -1 ? [...command, ...excludes] : [...command.slice(0, end), ...excludes, ...command.slice(end)];
}
