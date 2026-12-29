/**
 * Files that tools write rather than people: lockfiles, minified or bundled code, source maps and build output that
 * was committed. Their contents tell a model nothing it needs and cost it minutes of reading (a `package-lock.json`
 * alone is tens of thousands of tokens), so prompts name them without their contents.
 */

/** Lockfiles, by exact file name, in any language. */
const LOCKFILES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "poetry.lock",
  "uv.lock",
  "pdm.lock",
  "pipfile.lock",
  "cargo.lock",
  "go.sum",
  "gemfile.lock",
  "composer.lock",
  "podfile.lock",
  "package.resolved",
  "pubspec.lock",
  "mix.lock",
  "flake.lock",
  "gradle.lockfile",
  "packages.lock.json",
  "paket.lock",
  "conan.lock",
  "cabal.project.freeze",
]);

/** Other files a tool writes on its own when the project runs or builds, by exact file name. */
const TOOL_FILES: ReadonlySet<string> = new Set(["next-env.d.ts", "expo-env.d.ts"]);

/** Name endings of minified, bundled or mapped files. */
const GENERATED_SUFFIXES: readonly string[] = [".min.js", ".min.mjs", ".min.css", ".bundle.js", ".map", ".tsbuildinfo"];

/** Folders whose files are build output wherever they are, even when committed. */
const OUTPUT_FOLDERS: ReadonlySet<string> = new Set(["dist", "coverage", ".output"]);

/** A file whose average line is this long is minified, whatever its name. */
const MINIFIED_AVERAGE_LINE = 300;

/** Whether `path` names a lockfile, which a package manager writes from the dependency manifest. */
export function isLockfile(path: string): boolean {
  return LOCKFILES.has(path.slice(path.lastIndexOf("/") + 1).toLowerCase());
}

/** Whether `path` (project-relative, POSIX) names a lockfile, a minified or mapped file, or build output. */
export function isGeneratedPath(path: string): boolean {
  const parts = path.split("/");
  const name = (parts.at(-1) ?? "").toLowerCase();
  if (isLockfile(path) || TOOL_FILES.has(name)) return true;
  if (GENERATED_SUFFIXES.some((suffix) => name.endsWith(suffix))) return true;
  return parts.slice(0, -1).some((folder) => OUTPUT_FOLDERS.has(folder.toLowerCase()));
}

/** Whether text reads as minified: few, very long lines. */
export function looksMinified(text: string): boolean {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  if (lines.length === 0) return false;
  const average = lines.reduce((sum, line) => sum + line.length, 0) / lines.length;
  return average >= MINIFIED_AVERAGE_LINE;
}

/** Whether a file is generated, by its path or, when its text is known, by how it reads. */
export function isGeneratedFile(path: string, text?: string): boolean {
  return isGeneratedPath(path) || (text !== undefined && looksMinified(text));
}

/**
 * A short stand-in for a generated file's diff in a prompt: its header, and how many lines it adds and removes.
 * `patch` is the file's unified diff (or one hunk of it).
 */
export function generatedDiffSummary(file: string, patch: string): string {
  const lines = patch.split("\n");
  const header = lines.filter((line) => /^(?:diff --git|new file|deleted file|index |--- |\+\+\+ )/.test(line));
  const added = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
  const removed = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
  const note =
    `[${file} is generated (a lockfile, minified code or build output): ${added} lines added, ${removed} removed; ` +
    "contents not shown]";
  return `${[...header, note].join("\n")}\n`;
}
