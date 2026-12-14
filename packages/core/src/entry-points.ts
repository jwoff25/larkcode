import { posix } from "node:path";

/**
 * A file the user runs to try the project: one a package.json script or `bin` names, such as the `src/server.ts` in
 * `"dev": "tsx watch src/server.ts"`. Until it exists, every command that runs it fails, so LarkCode has the chunker
 * deliver it early and keeps manual tests from asking the user to run it before then.
 */
export interface EntryPoint {
  /** Project-relative POSIX path of the file that is run. */
  path: string;
  /** The package.json that names it. */
  packageJson: string;
  /** The script that runs it, or undefined when `bin` names it. */
  script: string | undefined;
  /** The script's command, or the `bin` entry's name. */
  command: string;
}

/** Extensions of files a script runs directly. */
const RUNNABLE_FILE = /\.(?:[cm]?[jt]sx?|py)$/;

/** Folders that hold build output: a script that runs `dist/server.js` runs whatever the build wrote, not a source file. */
const BUILD_OUTPUT_DIRS = new Set(["dist", "build", "out", ".next", ".output", "coverage"]);

/**
 * Every entry point the project's package.json files name, from `files` (project-relative path → contents). Ignores
 * package.json files that don't parse, files under node_modules, globs, flags and build output.
 */
export function findEntryPoints(files: ReadonlyMap<string, string>): EntryPoint[] {
  const found: EntryPoint[] = [];
  const seen = new Set<string>();
  const add = (entry: EntryPoint) => {
    const key = `${entry.path}\0${entry.packageJson}\0${entry.script ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push(entry);
  };
  const paths = [...files.keys()].filter(isPackageJson).sort();
  for (const packageJson of paths) {
    const manifest = parseManifest(files.get(packageJson) ?? "");
    if (manifest === undefined) continue;
    const dir = posix.dirname(packageJson);
    for (const [script, command] of Object.entries(manifest.scripts)) {
      for (const path of runnableFiles(command, dir)) add({ path, packageJson, script, command });
    }
    for (const [name, target] of Object.entries(manifest.bin)) {
      const path = runnableFile(target, dir);
      if (path !== undefined) add({ path, packageJson, script: undefined, command: name });
    }
  }
  return found;
}

/** The entry points whose file isn't among `paths`: running them fails until a chunk creates them. */
export function missingEntryPoints(entryPoints: readonly EntryPoint[], paths: Iterable<string>): EntryPoint[] {
  const present = new Set(paths);
  return entryPoints.filter((entry) => !present.has(entry.path));
}

/** Where an entry point is named, for a prompt: `the "dev" script in package.json (tsx watch src/server.ts)`. */
export function describeEntryPoint(entry: EntryPoint): string {
  return entry.script === undefined
    ? `the "${entry.command}" bin in ${entry.packageJson}`
    : `the "${entry.script}" script in ${entry.packageJson} (${entry.command})`;
}

/** Entry points grouped by file, one line each, for a prompt. */
export function renderEntryPoints(entryPoints: readonly EntryPoint[]): string[] {
  const byPath = new Map<string, EntryPoint[]>();
  for (const entry of entryPoints) byPath.set(entry.path, [...(byPath.get(entry.path) ?? []), entry]);
  return [...byPath].map(([path, entries]) => `- ${path}: run by ${entries.map(describeEntryPoint).join("; ")}`);
}

function isPackageJson(path: string): boolean {
  return posix.basename(path) === "package.json" && !path.split("/").includes("node_modules");
}

interface Manifest {
  scripts: Record<string, string>;
  bin: Record<string, string>;
}

function parseManifest(text: string): Manifest | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(json)) return undefined;
  const scripts = isRecord(json.scripts) ? stringEntries(json.scripts) : {};
  const bin =
    typeof json.bin === "string"
      ? { [typeof json.name === "string" ? json.name : "bin"]: json.bin }
      : isRecord(json.bin)
        ? stringEntries(json.bin)
        : {};
  return { scripts, bin };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringEntries(record: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).filter((e): e is [string, string] => typeof e[1] === "string"));
}

/** The source files a script command runs, resolved against the package's folder. */
function runnableFiles(command: string, dir: string): string[] {
  return command
    .split(/[\s;&|()]+/)
    .map((token) => runnableFile(token, dir))
    .filter((path): path is string => path !== undefined);
}

function runnableFile(token: string, dir: string): string | undefined {
  const word = token.replace(/^['"]|['"]$/g, "");
  if (word === "" || word.startsWith("-") || /[*?$={}<>]/.test(word) || !RUNNABLE_FILE.test(word)) return undefined;
  if (/^[a-z]+:/i.test(word) || posix.isAbsolute(word)) return undefined;
  const path = posix.normalize(posix.join(dir, word));
  if (path.startsWith("../")) return undefined;
  const relative = dir === "." ? path : posix.relative(dir, path);
  if (BUILD_OUTPUT_DIRS.has(relative.split("/")[0] ?? "")) return undefined;
  return path;
}

/**
 * Whether `text` (a manual test step, say) asks to run a missing entry point: it names the file (or, when no present
 * file shares it, just its file name) or runs one of the scripts that need it (`pnpm dev`, `npm run dev`, ...).
 */
export function mentionsMissingEntryPoint(
  text: string,
  missing: readonly EntryPoint[],
  presentPaths: readonly string[],
): EntryPoint | undefined {
  const presentNames = new Set(presentPaths.map((p) => posix.basename(p)));
  const scripts = scriptsRun(text);
  return missing.find((entry) => {
    if (containsWord(text, entry.path)) return true;
    const name = posix.basename(entry.path);
    if (!presentNames.has(name) && containsWord(text, name)) return true;
    return entry.script !== undefined && scripts.has(entry.script);
  });
}

function containsWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w./-])(?:\\./)?${escaped}(?![\\w/-])`).test(text);
}

/** Script names a command line runs with a package manager: `pnpm dev`, `npm run dev`, `npm start`, `yarn dev`. */
function scriptsRun(text: string): Set<string> {
  const names = new Set<string>();
  const pattern = /\b(npm|pnpm|yarn|bun)\s+(?:(?:--?[\w-]+(?:[ =][^\s-][^\s]*)?)\s+)*(?:run\s+)?([\w:.-]+)/g;
  for (const match of text.matchAll(pattern)) {
    const [, manager, name] = match;
    if (name === undefined) continue;
    if (manager === "npm" && !/\brun\s/.test(match[0]) && !["start", "test", "stop", "restart"].includes(name)) {
      continue;
    }
    names.add(name);
  }
  return names;
}
