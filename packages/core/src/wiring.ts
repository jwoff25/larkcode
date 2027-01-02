import { posix } from "node:path";
import { t } from "@larkcode/i18n";
import { fileKind } from "@larkcode/schema";
import type { GitHelper } from "./git.js";

/**
 * How a language's files reach each other: `path` languages import a file by its path or module name (JavaScript,
 * Python, Rust, PHP, Dart, Lua), `namespace` languages see every file of the module and use a file's code by its type
 * name (Java, Kotlin, C#, Swift, Ruby, Elixir), `go` sees every file of the package folder.
 */
type Linking = "path" | "namespace" | "go";

/** Languages whose wiring LarkCode checks, by extension. Files in other languages are never reported. */
const LINKING_BY_EXTENSION: ReadonlyMap<string, Linking> = new Map([
  ...["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts", "vue", "svelte", "astro"].map(
    (ext) => [ext, "path"] as const,
  ),
  ...["py", "rs", "php", "dart", "lua"].map((ext) => [ext, "path"] as const),
  ...["java", "kt", "scala", "groovy", "cs", "fs", "swift", "rb", "ex", "exs"].map(
    (ext) => [ext, "namespace"] as const,
  ),
  ["go", "go"],
]);

/** File names (without extension) that a runtime, build tool or framework loads by itself: entry points and the like. */
const SELF_LOADED_STEMS = new Set([
  // Entry points
  "main",
  "__main__",
  "app",
  "server",
  "cli",
  "program",
  "Program",
  "Main",
  "App",
  "lib",
  "build",
  "manage",
  "wsgi",
  "asgi",
  // Python and Django modules found by name
  "conftest",
  "setup",
  "settings",
  "urls",
  "models",
  "views",
  "admin",
  "apps",
  "tasks",
  "signals",
  // File-based routing (Next.js, Remix, SvelteKit, Nuxt) and middleware
  "page",
  "layout",
  "route",
  "template",
  "loading",
  "error",
  "not-found",
  "default",
  "middleware",
  "instrumentation",
]);

/** File names (without extension) of a program's entry point: before one exists, there is nothing to wire code into. */
const ENTRY_STEMS = new Set([
  "main",
  "__main__",
  "index",
  "app",
  "App",
  "server",
  "cli",
  "program",
  "Program",
  "Main",
  "manage",
  "lib",
]);

/** Extensions that import each other, so a JavaScript entry point counts for a TypeScript file. */
const JAVASCRIPT_EXTENSIONS = new Set(["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts", "vue", "svelte", "astro"]);

/** Folders whose files a framework or tool loads by itself: routes, migrations, scripts. */
const SELF_LOADED_FOLDERS = new Set(["pages", "routes", "migrations", "scripts", "bin", "cmd", "examples", "seeds"]);

/** Code that registers itself or runs on its own: an annotation a framework scans for, or a `main`. */
const SELF_LOADED_CONTENT =
  /@(?:RestController|Controller|Component|Service|Repository|Configuration|SpringBootApplication|Entity|WebServlet)\b|\[ApiController\]|static\s+(?:async\s+)?(?:void|int|Task)\s+Main\s*\(|static\s+void\s+main\s*\(|\bfun\s+main\s*\(|@main\b|__name__\s*==\s*["']__main__["']|^#!\/|\bfunc\s+main\s*\(\s*\)|\bfn\s+main\s*\(\s*\)/m;

/** Files that `index`, `__init__` or `mod` names stand for their folder. */
const FOLDER_STEMS = new Set(["index", "__init__", "mod"]);

/** A line in another project file that names one of the looked-for words. */
export interface ReferenceLine {
  path: string;
  text: string;
}

/** What `unwiredFiles` needs about the project with the chunk applied. */
export interface WiringProject {
  /** Every file in the project before the chunk. */
  basePaths: readonly string[];
  /** Every file in the project with the chunk applied. */
  paths: readonly string[];
  /** The new files' contents, by path. */
  contents: ReadonlyMap<string, string>;
  /**
   * The lines of project files that contain any of `words` as a whole word, ignoring case (the check filters them
   * again, matching case where the language does). Cheap to over-report.
   */
  linesNaming: (words: readonly string[]) => Promise<ReferenceLine[]>;
}

/**
 * The files among `added` (new in a chunk) that are program code nothing in the project uses yet: no other file
 * outside the tests imports, includes, mounts, registers or names it. The user can't try such code by hand, because
 * nothing that runs reaches it. Works for any language from paths and text alone, and errs towards "wired": files in
 * languages it doesn't know, entry points, framework-loaded files (routes, pages, migrations, annotated controllers)
 * and tests are never reported. A file only another unwired file uses isn't reported either: wiring the first wires
 * both. Nor is anything while the project had no entry point in the file's language before the chunk (a library's
 * first modules, say): there was nothing that runs to wire it into.
 */
export async function unwiredFiles(added: readonly string[], project: WiringProject): Promise<string[]> {
  const candidates = added.filter((path) => needsWiring(path, project));
  const unwired: string[] = [];
  for (const path of candidates) {
    const words = referenceWords(path);
    const lines = await project.linesNaming(words);
    const isUsed = lines.some(
      (line) =>
        line.path !== path && canReference(line.path, path) && words.some((word) => references(line.text, word, path)),
    );
    if (!isUsed) unwired.push(path);
  }
  return unwired;
}

/**
 * `unwiredFiles` for the files a commit adds: `added` (with their contents) are new in `sha` over `baseSha`, and
 * `paths` are the files at `sha`. Searches the commit with git grep.
 */
export async function unwiredFilesInCommit(
  git: GitHelper,
  commit: { baseSha: string; sha: string; paths: readonly string[] },
  added: readonly { path: string; content: string }[],
): Promise<string[]> {
  const { baseSha, sha, paths } = commit;
  return unwiredFiles(
    added.map((file) => file.path),
    {
      basePaths: await git.listFilesAt(baseSha),
      paths,
      contents: new Map(added.map((file) => [file.path, file.content])),
      linesNaming: (words) => git.grep({ pattern: wordsPattern(words), sha, paths: [], maxPerFile: 50 }),
    },
  );
}

/** One line for the chunker per unwired file: what's missing, and how to fix it. */
export function unwiredFileIssues(unwired: readonly string[]): string[] {
  return unwired.map(
    (path) =>
      `${path} is new in this chunk, but nothing in the project uses it, so the user can't try it. Wire it in ` +
      "where the program runs it: import it and mount, register, route or call it from the code that runs (the " +
      "entry point, router, parent component, main module or registry), replacing any stub or placeholder that " +
      "stands in for it. You may change that existing file for the wiring.",
  );
}

/** What the user is told when LarkCode kept a chunk whose new code nothing uses yet. */
export function unwiredWarning(unwired: readonly string[]): string {
  const it = unwired.length === 1 ? { subject: "it", object: "it" } : { subject: "they", object: "them" };
  return t`Nothing in the project uses ${unwired.join(", ")} yet, so ${it.subject} can't be tried by hand until a later chunk wires ${it.object} in. LarkCode kept the chunk because it builds.`;
}

function needsWiring(path: string, project: WiringProject): boolean {
  if (fileKind(path) !== "code") return false;
  const ext = extensionOf(path);
  const linking = LINKING_BY_EXTENSION.get(ext);
  if (linking === undefined) return false;
  if (path.endsWith(".d.ts") || /\.stories\.[^.]+$/.test(path)) return false;
  const stem = stemOf(path);
  const folders = posix.dirname(path).split("/");
  if (SELF_LOADED_STEMS.has(stem) || stem.startsWith("+") || stem.startsWith("_")) return false;
  if (folders.some((folder) => SELF_LOADED_FOLDERS.has(folder))) return false;
  if (SELF_LOADED_CONTENT.test(project.contents.get(path) ?? "")) return false;
  if (!project.basePaths.some((other) => isEntryPointFor(other, ext))) return false;
  // A folder's first file in Go starts a package nothing imports yet; any later file joins a package already there.
  if (linking === "go") {
    const dir = posix.dirname(path);
    return !project.paths.some(
      (other) => other !== path && other.endsWith(".go") && posix.dirname(other) === dir && fileKind(other) === "code",
    );
  }
  return true;
}

/** Whether `path` looks like an entry point of a program in the language of files with extension `ext`. */
function isEntryPointFor(path: string, ext: string): boolean {
  if (fileKind(path) !== "code" || !ENTRY_STEMS.has(stemOf(path))) return false;
  return sameLanguage(extensionOf(path), ext);
}

/**
 * Whether a line in `path` can wire in the file at `target`: code in the same language, pages and build files, not
 * tests, documentation or code in another language (a Go import path can end in the name of a Python file).
 */
function canReference(path: string, target: string): boolean {
  if (path.startsWith(".harness/") || path.split("/").includes("node_modules")) return false;
  if (fileKind(path) === "test" || /\.(?:md|mdx|markdown|txt|rst|adoc)$/i.test(path)) return false;
  const ext = extensionOf(path);
  return !LINKING_BY_EXTENSION.has(ext) || sameLanguage(ext, extensionOf(target));
}

function sameLanguage(a: string, b: string): boolean {
  return a === b || (JAVASCRIPT_EXTENSIONS.has(a) && JAVASCRIPT_EXTENSIONS.has(b));
}

/** The words another file uses to reach `path`: its name, its folder's for an index file, its type name. */
function referenceWords(path: string): string[] {
  const linking = LINKING_BY_EXTENSION.get(extensionOf(path));
  const stem = stemOf(path);
  const folder = posix.basename(posix.dirname(path));
  if (linking === "go") return [folder === "." ? stem : folder];
  const name = FOLDER_STEMS.has(stem) && folder !== "." ? folder : stem;
  return [...new Set([name, pascalCase(name)])];
}

/** Whether `text` (one line of another file) reaches the file at `path` through `word`. */
function references(text: string, word: string, path: string): boolean {
  const line = text.trim();
  if (isComment(line)) return false;
  const w = escapeRegExp(word);
  const linking = LINKING_BY_EXTENSION.get(extensionOf(path));
  // A path to it: "./components/Courtroom", 'app/courtroom', "github.com/x/y/courtroom", src="main.jsx".
  if (new RegExp(`[/\\\\]${w}(?:\\.[\\w]+)?(?![\\w/-])`).test(line)) return true;
  if (new RegExp(`['"\`]\\.?${w}(?:\\.[\\w]+)?['"\`]`).test(line)) return true;
  // Its file name, as a build file or HTML page lists it.
  if (new RegExp(`(?<![\\w.-])${w}\\.${escapeRegExp(extensionOf(path))}(?![\\w])`).test(line)) return true;
  // An import by module name: `from app.courtroom import x`, `mod courtroom;`, `use crate::courtroom`, `require x`.
  const importLine =
    /^(?:import|from|export|use|pub(?:\([\w:]+\))?\s+(?:use|mod)|mod|require(?:_relative|_once)?|include(?:_once)?|load|using|open|alias|@import|@use)\b/;
  if (importLine.test(line) && new RegExp(`(?<![\\w])${w}(?![\\w])`).test(line)) return true;
  // A namespace language uses a file's code by its type name anywhere.
  return linking === "namespace" && new RegExp(`(?<![\\w])${w}(?![\\w])`).test(line);
}

function isComment(line: string): boolean {
  if (/^#\s*(?:include|import)\b/.test(line)) return false;
  return /^(?:\/\/|\/\*|\*|#|--|<!--|;)/.test(line);
}

function extensionOf(path: string): string {
  const name = posix.basename(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function stemOf(path: string): string {
  const name = posix.basename(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? name : name.slice(0, dot);
}

/** `stick_figure` and `stick-figure` → `StickFigure`, so a snake_case Ruby or Elixir file matches its class. */
function pascalCase(name: string): string {
  return name
    .split(/[_-]/)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** An extended regular expression (for `git grep -E -i`) for lines that name any of `words` as a whole word. */
export function wordsPattern(words: readonly string[]): string {
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return `(^|[^A-Za-z0-9_])(${escaped.join("|")})([^A-Za-z0-9_]|$)`;
}
