import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { hasErrorCode } from "./errors.js";
import { GitHelper } from "./git.js";
import { atomicWrite, HARNESS_DIR } from "./store.js";

/** The project's ignore file, at the project root (the folder with `.harness/`). */
export const GITIGNORE_FILE = ".gitignore";

/** The comment above the lines `ensureGitignore` appends, so the user can see where they came from. */
export const GITIGNORE_HEADER = "# Added by LarkCode: its session state, secrets and installed packages";

interface IgnoreRule {
  /** The line appended when no existing line covers it. */
  readonly line: string;
  /** Existing lines (normalized, see `normalize`) that already cover it. */
  readonly coveredBy: readonly string[];
}

/**
 * What every LarkCode project ignores: its own state (`.harness/`, which holds the hidden answer key's metadata and
 * chat history), env files that commonly hold API keys, and installed packages, which would otherwise be copied into
 * every checkpoint. `.env.example` stays visible: it is the usual place for a project's key names without values.
 */
const IGNORE_RULES: readonly IgnoreRule[] = [
  { line: `${HARNESS_DIR}/`, coveredBy: [HARNESS_DIR, `${HARNESS_DIR}/*`, `${HARNESS_DIR}/**`] },
  { line: ".env", coveredBy: [".env", ".env*"] },
  { line: ".env.*", coveredBy: [".env.*", ".env*"] },
  { line: ".envrc", coveredBy: [".envrc", ".env*"] },
  { line: "node_modules/", coveredBy: ["node_modules", "node_modules/*", "node_modules/**"] },
  { line: ".DS_Store", coveredBy: [".DS_Store"] },
];

/** Added after `.env.*`, which would otherwise hide it. */
const ENV_EXAMPLE_EXCEPTION = "!.env.example";

/** What `ensureGitignore` did to the project's `.gitignore`. */
export interface GitignoreResult {
  status: "created" | "updated" | "unchanged" | "skipped";
  /** The lines it appended, in order; empty unless created or updated. */
  added: string[];
}

/** What `ensureProjectGit` did. */
export interface ProjectGitResult {
  /** True when the project wasn't in a repository, so `git init` ran. */
  createdRepo: boolean;
  gitignore: GitignoreResult;
}

/**
 * Makes sure `root` is in a git repository (running `git init` when it isn't inside one; a folder inside another
 * repository's working tree uses that repository, as checkpoints always have) and that its `.gitignore` ignores LarkCode's state, env files and installed
 * packages. Safe to run again: it only appends rules that no existing line covers.
 */
export async function ensureProjectGit(
  root: string,
  options: { signal?: AbortSignal } = {},
): Promise<ProjectGitResult> {
  const git = new GitHelper(root, { signal: options.signal });
  const createdRepo = !(await git.isRepo());
  if (createdRepo) await git.init();
  return { createdRepo, gitignore: await ensureGitignore(root) };
}

/**
 * Appends LarkCode's ignore rules that `root/.gitignore` is missing, under a comment, keeping every existing line and
 * the file's line endings. Creates the file when there is none. Leaves a `.gitignore` that is a symbolic link or not a
 * file alone (`skipped`), since writing through a link could change a file outside the project.
 */
export async function ensureGitignore(root: string): Promise<GitignoreResult> {
  const path = join(root, GITIGNORE_FILE);
  const existing = await readIgnoreFile(path);
  if (existing === null) return { status: "skipped", added: [] };

  const present = new Set((existing ?? "").split(/\r?\n/).map(normalize));
  const added = IGNORE_RULES.filter(
    (rule) => !present.has(normalize(rule.line)) && !rule.coveredBy.some((line) => present.has(normalize(line))),
  ).map((rule) => rule.line);
  if (added.includes(".env.*") && ![...present].some((line) => line.includes(".env.example"))) {
    added.push(ENV_EXAMPLE_EXCEPTION);
  }
  if (added.length === 0) return { status: "unchanged", added };

  const eol = existing?.includes("\r\n") ? "\r\n" : "\n";
  const before = existing ?? "";
  const separator = before === "" ? "" : before.endsWith("\n") ? eol : `${eol}${eol}`;
  await atomicWrite(path, `${before}${separator}${[GITIGNORE_HEADER, ...added].join(eol)}${eol}`);
  return { status: existing === undefined ? "created" : "updated", added };
}

/** One line for the user about what `ensureGitignore` changed, or undefined when it changed nothing. */
export function gitignoreMessage(result: GitignoreResult): string | undefined {
  const lines = result.added.join(", ");
  if (result.status === "created") return `Created .gitignore ignoring ${lines}`;
  if (result.status === "updated") return `Added ${lines} to .gitignore`;
  if (result.status === "skipped") return ".gitignore is a link or not a file, so LarkCode left it alone";
  return undefined;
}

/**
 * A `.gitignore` line reduced to what it matches for these rules: comments and blanks become "", and a leading `/` or
 * `**\/` and a trailing `/` are dropped, so `/.harness/`, `.harness/` and `.harness` compare equal.
 */
function normalize(line: string): string {
  const trimmed = line.trim();
  if (trimmed === "" || trimmed.startsWith("#")) return "";
  return trimmed.replace(/^(\*\*\/|\/)/, "").replace(/\/$/, "");
}

/** The file's text, undefined when it doesn't exist, or null when it's a link or not a regular file. */
async function readIgnoreFile(path: string): Promise<string | undefined | null> {
  try {
    if (!(await lstat(path)).isFile()) return null;
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return undefined;
    throw err;
  }
  return readFile(path, "utf8");
}
