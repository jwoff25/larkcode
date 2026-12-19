import { posix } from "node:path";
import { z } from "zod";

/** A file that says how the project is built and run, as the manual tests prompt shows it. */
export interface RunFile {
  path: string;
  /** The parts that say how to build and run it (a package.json's scripts), cut to `MAX_RUN_FILE_CHARS`. */
  content: string;
}

/** What the manual tests prompt is told about running the project, so the prerequisites can say how. */
export interface RunInfo {
  runFiles: RunFile[];
  /** Project files, up to `MAX_LISTED_PATHS`, so the prompt knows what can be opened or run. */
  paths: string[];
  /** How many project files `paths` leaves out. */
  morePaths: number;
}

/** The most run files shown. */
export const MAX_RUN_FILES = 8;
/** The longest run file shown, in characters. */
export const MAX_RUN_FILE_CHARS = 2_000;
/** The most project paths listed. */
export const MAX_LISTED_PATHS = 150;

/** File names that say how a project is built, started or served, in any language. */
const RUN_FILE_NAMES = new Set([
  "package.json",
  "deno.json",
  "makefile",
  "gnumakefile",
  "justfile",
  "procfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "dockerfile",
  "cargo.toml",
  "go.mod",
  "pyproject.toml",
  "manage.py",
  "cmakelists.txt",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "gemfile",
  "mix.exs",
  "pubspec.yaml",
  "readme.md",
]);
const RUN_FILE_EXTENSIONS = [".csproj", ".fsproj", ".sln"];

/** Folders whose files never say how the project runs. */
const SKIPPED_DIRS = new Set(["node_modules", ".harness", ".git", "vendor", "dist", "build", "target", ".venv"]);

/** Whether `path` (project-relative, POSIX) is a run file at most two folders deep and outside skipped folders. */
export function isRunFile(path: string): boolean {
  const parts = path.split("/");
  if (parts.length > 3 || parts.some((part) => SKIPPED_DIRS.has(part))) return false;
  const name = posix.basename(path).toLowerCase();
  return RUN_FILE_NAMES.has(name) || RUN_FILE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

/**
 * What a run file shows the prompt: a package.json's `scripts`, `bin` and `main` (the rest is noise), anything else
 * as it is; cut to `MAX_RUN_FILE_CHARS`.
 */
export function runFileContent(path: string, content: string): string {
  let shown = content;
  if (posix.basename(path) === "package.json") {
    const manifest = parseObject(content);
    if (manifest !== undefined) {
      const picked = Object.fromEntries(
        ["name", "main", "type", "bin", "scripts"].flatMap((key) =>
          manifest[key] === undefined ? [] : [[key, manifest[key]]],
        ),
      );
      shown = JSON.stringify(picked, null, 2);
    }
  }
  return shown.length > MAX_RUN_FILE_CHARS ? `${shown.slice(0, MAX_RUN_FILE_CHARS)}\n…(cut)` : shown;
}

/** `text` as a JSON object, or undefined when it isn't one (a broken package.json is shown as it is). */
function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    return z.record(z.string(), z.unknown()).safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/**
 * The run info for a project with files `paths`, reading each run file with `read` (undefined when it can't).
 * Shallower run files come first.
 */
export async function collectRunInfo(
  paths: readonly string[],
  read: (path: string) => Promise<string | undefined>,
): Promise<RunInfo> {
  const candidates = paths
    .filter(isRunFile)
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, MAX_RUN_FILES);
  const runFiles: RunFile[] = [];
  for (const path of candidates) {
    const content = await read(path);
    if (content !== undefined) runFiles.push({ path, content: runFileContent(path, content) });
  }
  const listed = paths.filter((path) => !path.split("/").some((part) => SKIPPED_DIRS.has(part)));
  return {
    runFiles,
    paths: listed.slice(0, MAX_LISTED_PATHS),
    morePaths: Math.max(0, listed.length - MAX_LISTED_PATHS),
  };
}
