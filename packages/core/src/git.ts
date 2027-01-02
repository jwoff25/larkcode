import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { copyFile, lstat, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Message, msg, t, textOf } from "@larkcode/i18n";
import { CHECKPOINT_REF_PREFIX, chatFileNamed, isTestFile, LEGACY_REF_ROOT, REF_ROOT } from "@larkcode/schema";
import { trackActivity } from "./activity.js";
import { binaryBlobOf, binaryStandIn } from "./binary-content.js";
import { readChatFile } from "./chat-files.js";
import { dependencyFolders, isInFolders } from "./dependency-folders.js";
import { hideEnvValues, isEnvFile, readHiddenEnvFile } from "./env-files.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { isLockfile } from "./generated-files.js";
import { ProcessLimit } from "./process-limit.js";
import { HARNESS_DIR, HARNESS_FILES, HarnessStore } from "./store.js";

/** How long a single git command may run before it is killed. */
export const DEFAULT_GIT_TIMEOUT_MS = 60_000;

/** Commits made for users with no git identity are attributed to the product, not to a made-up person. */
const FALLBACK_IDENTITY = { name: "LarkCode", email: "larkcode@localhost" };

/** Labels become the last component of a ref name, so keep them to characters git accepts everywhere. */
const CHECKPOINT_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** A snapshot commit and the ref that points at it. */
export interface Checkpoint {
  readonly sha: string;
  readonly ref: string;
}

/** A checkpoint as listed: its ref, commit and when it was taken. */
export interface ListedCheckpoint extends Checkpoint {
  /** The commit's date, ISO 8601. */
  readonly date: string;
}

/** Options shared by every git call a `GitHelper` makes. */
export interface GitHelperOptions {
  /** Cancels any running git command. */
  signal?: AbortSignal;
  timeoutMs?: number;
}

type GitResult = { exitCode: number; stdout: string; stderr: string };

/** One line `GitHelper.grep` found: the file, its 1-based line number and the line's text. */
export interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

/** Extra settings for one git call. */
type GitCallOptions = {
  cwd?: string;
  env?: Record<string, string>;
  input?: string | Uint8Array;
  /** How stdout is decoded; UTF-8 unless set. */
  encoding?: "latin1";
};

/** Lines a change adds plus removes: all of them, and the share in test files, which the line budget doesn't count. */
export interface ChunkLines {
  total: number;
  tests: number;
}

/** A file to write into a commit: a project-relative POSIX path and its full text. */
export interface FileContent {
  readonly path: string;
  readonly content: string;
}

/** A file in a commit's tree. */
export interface TreeEntry {
  /** Such as `100644`, or `100755` for an executable. */
  readonly mode: string;
  readonly blob: string;
}

/** A file to set in a commit, by its path from the repository's top: its new entry, or undefined to delete it. */
export interface PathChange {
  readonly path: string;
  readonly entry: TreeEntry | undefined;
}

/** A commit as `recentCommits` lists it. */
export interface CommitSummary {
  readonly sha: string;
  /** The first parent, or undefined for a root commit. */
  readonly parent: string | undefined;
  /** The author date, ISO 8601. */
  readonly date: string;
  readonly subject: string;
  /** The requested trailers the commit has, by key. */
  readonly trailers: Readonly<Record<string, string>>;
}

/** How a commit changed one file. */
export interface FileChange {
  /** POSIX, relative to the helper's `cwd`. */
  readonly path: string;
  readonly status: "added" | "modified" | "deleted";
}

/** The tree with no files, which every repository can name without storing it. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Files in the git folder that mean an operation is under way, with how to name it to the user. */
const OPERATION_MARKERS: readonly (readonly [string, Message])[] = [
  ["MERGE_HEAD", msg("a merge")],
  ["rebase-merge", msg("a rebase")],
  ["rebase-apply", msg("a rebase or git am")],
  ["CHERRY_PICK_HEAD", msg("a cherry-pick")],
  ["REVERT_HEAD", msg("a revert")],
  ["BISECT_LOG", msg("a bisect")],
];

/** A line for `git update-index --index-info` that sets or (with mode 0) removes a path. */
function indexInfoLine({ path, entry }: PathChange): string {
  return entry ? `${entry.mode} ${entry.blob}\t${path}` : `0 ${"0".repeat(40)}\t${path}`;
}

/** A pathspec that matches `path` exactly, even when it holds glob characters. */
function literalPath(path: string): string {
  return `:(literal)${path}`;
}

/** A whole object id, SHA-1 or SHA-256, as opposed to a ref or a shortened id. */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** How many commits' file listings a helper keeps: a step compares a few commits, and a large project's are big. */
const MAX_TREE_LISTINGS = 8;

/** Mode for files new to the tree: a regular, non-executable file. */
const REGULAR_FILE_MODE = "100644";

/** Where a repository's files live, as seen from a helper's `cwd`. */
interface RepoPaths {
  /** The absolute path of the `.git` folder (or of a worktree's private git folder). */
  readonly gitDir: string;
  /** The absolute path of the work tree's top. */
  readonly top: string;
  /** Where `cwd` sits below `top`, with a trailing slash, or "" at the top itself. */
  readonly prefix: string;
}

/**
 * Folders whose legacy refs this process has already moved. Every core operation makes its own helper, and spawning git
 * is slow on Windows, so the move runs once per folder per process instead of once per helper.
 */
const legacyRefsMovedIn = new Map<string, Promise<void>>();

/** The most git processes LarkCode runs at once, across every helper in this process. */
export const MAX_CONCURRENT_GIT = 8;

/**
 * Every git process goes through this, so callers can map over thousands of files (a diff per file when a chunk's
 * edits include an unignored node_modules) without running out of file descriptors (see `ProcessLimit`).
 * Exported for tests.
 */
export const gitProcesses = new ProcessLimit(MAX_CONCURRENT_GIT);

/** Long enough that no line of code or prose is taken for one. */
export const MERGE_MARK_SIZE = 23;

/** The texts of a three-way merge. */
interface MergedTexts {
  current: string;
  base: string;
  other: string;
}

/**
 * Thin wrapper over the system git. Checkpoints are snapshot commits stored under `refs/larkcode/`,
 * built with a throwaway index, so they never move the user's HEAD, branch, or staging area.
 */
export class GitHelper {
  // A helper lives for one operation, so the repository's layout and the user's identity can't change under it.
  // Caching them saves several git processes per commit, which matters on Windows, where each one is slow to start.
  private repoPaths: Promise<RepoPaths> | undefined;
  private identity: Promise<Record<string, string>> | undefined;
  /** What `treeFiles` read, by commit, oldest first. */
  private readonly treeListings = new Map<string, Promise<ReadonlyMap<string, TreeEntry>>>();

  constructor(
    readonly cwd: string,
    private readonly options: GitHelperOptions = {},
  ) {}

  /** True inside a git work tree; false in a folder that isn't part of a repository. */
  async isRepo(): Promise<boolean> {
    const result = await this.tryGit(["rev-parse", "--is-inside-work-tree"]);
    if (result.exitCode === 0) return result.stdout.trim() === "true";
    if (/not a git repository/i.test(result.stderr)) return false;
    throw gitFailure(["rev-parse", "--is-inside-work-tree"], result);
  }

  /** Runs `git init` in `cwd`. */
  async init(): Promise<void> {
    await this.git(["init", "--quiet"]);
  }

  /** The commit HEAD points at, or undefined in a repository with no commits yet. */
  headSha(): Promise<string | undefined> {
    return this.resolveRef("HEAD");
  }

  /** The tree of commit `sha`: the same for two commits with the same files, whoever made them and when. */
  async treeOf(sha: string): Promise<string> {
    return (await this.git(["rev-parse", "--verify", `${sha}^{tree}`])).trim();
  }

  /** The commit a ref points at, or undefined when the ref doesn't exist. */
  async resolveRef(ref: string): Promise<string | undefined> {
    const args = ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`];
    const result = await this.tryGit(args);
    if (result.exitCode === 0) return result.stdout.trim();
    // --verify --quiet exits 1 with no output when the ref is missing; anything else is a real failure.
    if (result.exitCode === 1) return undefined;
    throw gitFailure(args, result);
  }

  /**
   * Snapshot the whole working tree (respecting .gitignore), with LarkCode's own state added under `HARNESS_DIR`, as a
   * commit whose parent is HEAD, and point `refs/larkcode/checkpoints/<label>` at it. The state is in the commit only,
   * never in the project's folder. Throws if `label` isn't a plain ref component.
   */
  async checkpoint(label: string, message: string): Promise<Checkpoint> {
    if (!CHECKPOINT_LABEL_PATTERN.test(label)) throw new Error(`Invalid checkpoint label: ${JSON.stringify(label)}`);
    return trackActivity(t`Saving a checkpoint of the project`, () => this.writeCheckpoint(label, message));
  }

  private async writeCheckpoint(label: string, message: string): Promise<Checkpoint> {
    const [{ top, gitDir, prefix }, parent, identity] = await Promise.all([
      this.paths(),
      this.headSha(),
      this.identityEnv(),
    ]);
    const tmpIndex = join(gitDir, `larkcode-index-${process.pid}-${Date.now()}`);
    try {
      await copyRealIndex(join(gitDir, "index"), tmpIndex);
      const env = { ...identity, GIT_INDEX_FILE: tmpIndex };
      const g = (args: string[], input?: string) => this.git(args, { cwd: top, env, input });
      // Untracked dependency, build and cache folders stay out even without a .gitignore (see dependency-folders.ts).
      // Pathspecs go through stdin, since a Python project can have hundreds of __pycache__ folders.
      const skipped = (await this.untrackedDependencyFolders(top)).map((folder) => `:(exclude,literal)${folder}`);
      await g(["add", "--all", "--pathspec-from-file=-", "--pathspec-file-nul"], [".", ...skipped].join("\0"));
      // Tracked files inside those folders still follow the working tree, as the user chose to commit them.
      // With no pathspec: newer git refuses one, even ".", that matches no tracked file, as in a repository without any.
      await g(["add", "--update"]);
      await this.addState(prefix, g);
      // Env files go in with their values hidden, ignored or not, so chunks can change them and no secret is kept.
      const envFiles = await envFilesIn(top, splitNul(await g(["ls-files", "-z", "--cached"])));
      const shown = envFiles.length === 0 ? { files: {} } : await new HarnessStore(this.cwd).readShownEnvValues();
      const envEntries: string[] = [];
      for (const path of envFiles) {
        const fromCwd = path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
        const values = fromCwd === undefined ? {} : (shown.files[fromCwd] ?? {});
        const content = await readFile(join(top, ...path.split("/")), "utf8");
        const blob = await this.writeBlob(hideEnvValues(content, values));
        envEntries.push(`${REGULAR_FILE_MODE} ${blob}\t${path}`);
      }
      if (envEntries.length > 0) await g(["update-index", "--add", "--index-info"], `${envEntries.join("\n")}\n`);
      const tree = await g(["write-tree"]);
      // Checkpoints are private refs; signing them would only add a pinentry prompt.
      const commitArgs = ["commit-tree", "--no-gpg-sign", tree, "-m", message];
      if (parent) commitArgs.push("-p", parent);
      const sha = await g(commitArgs);
      const ref = `${CHECKPOINT_REF_PREFIX}${label}`;
      await g(["update-ref", ref, sha]);
      return { sha, ref };
    } finally {
      await rm(tmpIndex, { force: true });
    }
  }

  /**
   * Puts LarkCode's state for the project in the index `g` uses, under `HARNESS_DIR`, in place of anything there. Work
   * saved by an interrupted step stays out: it only applies to the session as it is now, never to one restored later.
   */
  private async addState(prefix: string, g: (args: string[], input?: string) => Promise<string>): Promise<void> {
    await g(["rm", "-r", "--cached", "--quiet", "--ignore-unmatch", "--", `:(literal)${prefix}${HARNESS_DIR}`]);
    const { dir } = new HarnessStore(this.cwd);
    const files = (await filesBelow(dir)).filter((file) => file !== HARNESS_FILES.resume && !file.endsWith(".tmp"));
    if (files.length === 0) return;
    const input = files.map((file) => `${join(dir, ...file.split("/"))}\n`).join("");
    const blobs = (await g(["hash-object", "-w", "--no-filters", "--stdin-paths"], input)).split(/\r?\n/);
    const entries = files.map((file, i) => `${REGULAR_FILE_MODE} ${blobs[i]}\t${prefix}${HARNESS_DIR}/${file}\n`);
    await g(["update-index", "--add", "--index-info"], entries.join(""));
  }

  /**
   * Builds a commit whose tree is `base`'s tree with `files` written over it and `deleted` taken out, and whose
   * parent is `base`. Uses a throwaway index and writes objects only, so the working tree, HEAD and staging area are
   * untouched. Files that already exist keep their mode. Paths are relative to `cwd`, which may be below the repository's top. A
   * file whose content stands for a file from the chat (`chatFileStandIn`) or for a binary file (`showFile`) gets that
   * file's bytes. Returns the new commit's sha; point a ref at it to keep it.
   * @throws LarkCodeError when a file stands for a chat file there is none of.
   */
  async commitFiles(options: {
    base: string;
    files: readonly FileContent[];
    /** Files to take out of `base`'s tree; one it doesn't have is ignored. */
    deleted?: readonly string[];
    /** The commit it follows; `base` unless set. */
    parent?: string;
    message: string;
  }): Promise<string> {
    const { base, files, deleted = [], parent = base, message } = options;
    const [{ gitDir, prefix }, identity, existing] = await Promise.all([
      this.paths(),
      this.identityEnv(),
      this.treeFiles(base),
    ]);
    const tmpIndex = join(gitDir, `larkcode-index-${process.pid}-${randomUUID()}`);
    try {
      const env = { ...identity, GIT_INDEX_FILE: tmpIndex };
      await this.git(["read-tree", base], { env });
      const entries = deleted.map((path) => indexInfoLine({ path: prefix + path, entry: undefined }));
      for (const file of files) {
        const blob = await this.blobFor(file);
        const path = prefix + file.path;
        entries.push(`${existing.get(path)?.mode ?? REGULAR_FILE_MODE} ${blob}\t${path}`);
      }
      if (entries.length > 0) {
        await this.git(["update-index", "--index-info"], { env, input: `${entries.join("\n")}\n` });
      }
      const tree = await this.git(["write-tree"], { env });
      return await this.git(["commit-tree", "--no-gpg-sign", tree, "-p", parent, "-m", message], { env });
    } finally {
      await rm(tmpIndex, { force: true });
    }
  }

  /** Stores the contents `commitFiles` gives a file and returns their blob id. */
  private async blobFor({ path, content }: FileContent): Promise<string> {
    const chatFile = chatFileNamed(content);
    if (chatFile !== undefined) {
      const bytes = await readChatFile(this.cwd, chatFile);
      if (bytes === undefined) {
        throw new LarkCodeError(t`${path} should be the file ${chatFile} from the chat, but there is no such file.`);
      }
      return this.git(["hash-object", "-w", "--stdin"], { input: bytes });
    }
    const binary = binaryBlobOf(content);
    if (binary !== undefined && (await this.tryGit(["cat-file", "-e", `${binary}^{blob}`])).exitCode === 0)
      return binary;
    return this.git(["hash-object", "-w", "--stdin"], { input: content });
  }

  /**
   * Commits `changes` on top of HEAD and moves the current branch (or a detached HEAD) to the new commit, as `git commit`
   * would, then stages the same entries in the real index so `git status` shows them as committed. The working tree is
   * not touched: callers write the files themselves. Builds the tree with a throwaway index, so whatever else the user
   * has staged stays staged and out of the commit. Paths are from the repository's top. Returns the new commit, or
   * undefined when the changes leave HEAD's files as they are (nothing is committed).
   * @throws LarkCodeError when HEAD moved while the commit was being made.
   */
  async commitOnHead(options: { changes: readonly PathChange[]; message: string }): Promise<string | undefined> {
    const { changes, message } = options;
    if (changes.length === 0) return undefined;
    const [{ gitDir, top }, head, identity] = await Promise.all([this.paths(), this.headSha(), this.identityEnv()]);
    const indexInfo = `${changes.map(indexInfoLine).join("\n")}\n`;
    const tmpIndex = join(gitDir, `larkcode-index-${process.pid}-${randomUUID()}`);
    let sha: string;
    try {
      const env = { ...identity, GIT_INDEX_FILE: tmpIndex };
      const g = (args: string[], input?: string) => this.git(args, { cwd: top, env, input });
      await g(head ? ["read-tree", head] : ["read-tree", "--empty"]);
      await g(["update-index", "--index-info"], indexInfo);
      const tree = await g(["write-tree"]);
      if (tree === (head ? await this.treeOf(head) : EMPTY_TREE)) return undefined;
      // Like checkpoints, these commits are made without a terminal, where a signing prompt could never be answered.
      sha = await g(["commit-tree", "--no-gpg-sign", tree, ...(head ? ["-p", head] : []), "-m", message]);
    } finally {
      await rm(tmpIndex, { force: true });
    }
    // The old value makes the move fail, rather than drop a commit, if something else moved HEAD meanwhile.
    const subject = message.split("\n")[0] ?? "";
    await this.git(["update-ref", "-m", `commit: ${subject}`, "HEAD", sha, head ?? ""], { cwd: top });
    await this.git(["update-index", "--index-info"], { cwd: top, input: indexInfo });
    return sha;
  }

  /** The mode and blob of each of `paths` (from the repository's top) in commit `sha`; missing files are left out. */
  async treeEntries(sha: string, paths: readonly string[]): Promise<Map<string, TreeEntry>> {
    const entries = new Map<string, TreeEntry>();
    if (paths.length === 0) return entries;
    const listing = await this.git(["ls-tree", "-z", "--full-tree", sha, "--", ...paths.map(literalPath)]);
    for (const line of listing.split("\0")) {
      // Each entry is "<mode> <type> <object>\t<path>".
      const [meta, path] = line.split("\t");
      const [mode, type, blob] = meta?.split(" ") ?? [];
      if (path !== undefined && type === "blob" && mode !== undefined && blob !== undefined)
        entries.set(path, { mode, blob });
    }
    return entries;
  }

  /** Project-relative POSIX paths (from `cwd`) as paths from the repository's top. */
  async fromTop(paths: readonly string[]): Promise<string[]> {
    const { prefix } = await this.paths();
    return paths.map((path) => prefix + path);
  }

  /** Stores `content` as a blob, exactly as given (no line-ending filters), and returns its id. */
  writeBlob(content: string): Promise<string> {
    return this.git(["hash-object", "-w", "--no-filters", "--stdin"], { input: content });
  }

  /** The text of blob `blob`. */
  async readBlob(blob: string): Promise<string> {
    const result = await this.tryGit(["cat-file", "blob", blob]);
    if (result.exitCode !== 0) throw gitFailure(["cat-file", "blob", blob], result);
    return result.stdout;
  }

  /** Writes `paths` (relative to `cwd`) from the real index to the working tree, overwriting what is there. */
  async checkoutFromIndex(paths: readonly string[]): Promise<void> {
    if (paths.length > 0) await this.git(["checkout-index", "--force", "--quiet", "--", ...paths]);
  }

  /**
   * A three-way merge of text: `current` with the change from `base` to `other` applied, as `git merge-file`
   * does. Undefined when the change conflicts with `current`.
   */
  async mergeText(options: MergedTexts): Promise<string | undefined> {
    const { text, clashes } = await this.mergeWithClashes(options);
    return clashes === 0 ? text : undefined;
  }

  /**
   * `mergeText`, with each place where the change conflicts with `current` marked: `current`'s lines, `base`'s and
   * `other`'s between lines of `MERGE_MARK_SIZE` marks (`<`, `|`, `=` and `>`).
   */
  async mergeWithClashes(options: MergedTexts): Promise<{ text: string; clashes: number }> {
    const dir = await mkdtemp(join(tmpdir(), "larkcode-merge-"));
    try {
      const files = ["current", "base", "other"] as const;
      await Promise.all(files.map((name) => writeFile(join(dir, name), options[name])));
      const style = ["--diff3", `--marker-size=${MERGE_MARK_SIZE}`];
      const args = ["merge-file", "--stdout", "--quiet", ...style, ...files.map((name) => join(dir, name))];
      const result = await this.runGit(args);
      // merge-file exits with the number of conflicts; a negative exit (255 here) is an error, such as binary input.
      if (result.exitCode >= 0 && result.exitCode < 128) return { text: result.stdout, clashes: result.exitCode };
      throw gitFailure(args, result);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** What git is in the middle of (such as "a merge"), or undefined when no merge, rebase or similar is under way. */
  async operationInProgress(): Promise<string | undefined> {
    const { gitDir } = await this.paths();
    for (const [file, name] of OPERATION_MARKERS) {
      if (await exists(join(gitDir, file))) return textOf(name);
    }
    return undefined;
  }

  /** Whether commit `ancestor` is `descendant` or one of its ancestors. */
  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    const args = ["merge-base", "--is-ancestor", ancestor, descendant];
    const result = await this.tryGit(args);
    if (result.exitCode === 0) return true;
    if (result.exitCode === 1) return false;
    throw gitFailure(args, result);
  }

  /**
   * The newest commits reachable from HEAD that change something below `cwd`, newest first, with the values of the
   * given trailer keys (the last value wins when a key is repeated). Empty in a repository with no commits.
   */
  async recentCommits(options: { limit: number; trailers: readonly string[] }): Promise<CommitSummary[]> {
    if ((await this.headSha()) === undefined) return [];
    const trailerFormats = options.trailers.map((key) => `%(trailers:key=${key},valueonly,separator=%x1d)`);
    const format = ["%H", "%P", "%aI", "%s", ...trailerFormats].join("%x1f");
    const listing = await this.git([
      "log",
      `--max-count=${options.limit}`,
      `--format=%x1e${format}`,
      "HEAD",
      "--",
      ".",
    ]);
    return listing
      .split("\x1e")
      .filter((record) => record.trim() !== "")
      .map((record) => {
        const [sha = "", parents = "", date = "", subject = "", ...values] = record.trim().split("\x1f");
        const trailers: Record<string, string> = {};
        options.trailers.forEach((key, i) => {
          const value = values[i]?.split("\x1d").pop()?.trim();
          if (value) trailers[key] = value;
        });
        return { sha, parent: parents.split(" ")[0] || undefined, date, subject, trailers };
      });
  }

  /** The files commit `sha` changes within `pathspec` (relative to `cwd`), compared with its first parent. */
  async commitChanges(sha: string, pathspec: readonly string[]): Promise<FileChange[]> {
    const args = ["diff-tree", "-r", "-z", "--root", "--no-commit-id", "--name-status", "--no-renames", "--relative"];
    const listing = await this.git([...args, sha, "--", ...pathspec]);
    const fields = listing.split("\0");
    const changes: FileChange[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const status = fields[i];
      const path = fields[i + 1];
      if (path === undefined || path === "") continue;
      changes.push({ path, status: status === "A" ? "added" : status === "D" ? "deleted" : "modified" });
    }
    return changes;
  }

  /** Project files git would snapshot: tracked and untracked, minus ignored ones, as POSIX paths from the top. */
  async listFiles(): Promise<string[]> {
    const [tracked, untracked] = await Promise.all([
      this.git(["ls-files", "-z", "--cached", "--deduplicate"]),
      this.untrackedFiles(this.cwd),
    ]);
    const skipped = await this.dependencyFoldersAmong(untracked, this.cwd);
    const others = untracked.filter((path) => !isInFolders(path, skipped));
    const listed = [...splitNul(tracked), ...others];
    return [...new Set([...listed, ...(await envFilesIn(this.cwd, listed))])].sort();
  }

  /**
   * The untracked (and not ignored) dependency, build and cache folders below `dir`, relative to it, such as a
   * node_modules that no `.gitignore` lists (see `dependencyFolders`).
   */
  async untrackedDependencyFolders(dir: string = this.cwd): Promise<string[]> {
    return this.dependencyFoldersAmong(await this.untrackedFiles(dir), dir);
  }

  /** The lockfiles below `dir`, relative to it, that nobody committed or ignored, leaving out those of installed packages. */
  async untrackedLockfiles(dir: string): Promise<string[]> {
    const untracked = await this.untrackedFiles(dir);
    const skipped = await this.dependencyFoldersAmong(untracked, dir);
    return untracked.filter((path) => isLockfile(path) && !isInFolders(path, skipped));
  }

  private dependencyFoldersAmong(untracked: readonly string[], dir: string): Promise<string[]> {
    return dependencyFolders(untracked, async (folder) => {
      try {
        return await readdir(join(dir, ...folder.split("/").filter(Boolean)));
      } catch {
        // A folder that vanished or can't be read has no manifest to find.
        return [];
      }
    });
  }

  /** Untracked, not ignored files below `dir`, relative to it. An untracked nested repository (a `dir/` entry) holds none of ours. */
  private async untrackedFiles(dir: string): Promise<string[]> {
    const listing = await this.git(["ls-files", "-z", "--others", "--exclude-standard"], { cwd: dir });
    return splitNul(listing).filter((path) => !path.endsWith("/"));
  }

  /** The file paths in commit `sha` below `cwd`, relative to `cwd`, as POSIX paths. Submodules are left out. */
  async listFilesAt(sha: string): Promise<string[]> {
    return [...(await this.treeFiles(sha)).keys()];
  }

  /** Each file path in commit `sha` below `cwd` (relative to `cwd`) mapped to its blob id. */
  async blobIds(sha: string): Promise<Map<string, string>> {
    return new Map([...(await this.treeFiles(sha))].map(([path, { blob }]) => [path, blob]));
  }

  /** Every checkpoint under `refs/larkcode/checkpoints/`, newest first. */
  async listCheckpoints(): Promise<ListedCheckpoint[]> {
    const format = "%(refname)%00%(objectname)%00%(committerdate:iso-strict)";
    const listing = await this.git([
      "for-each-ref",
      "--sort=-committerdate",
      `--format=${format}`,
      CHECKPOINT_REF_PREFIX,
    ]);
    return listing.split("\n").flatMap((line) => {
      const [ref, sha, date] = line.split("\0");
      return ref && sha && date ? [{ ref, sha, date: new Date(date).toISOString() }] : [];
    });
  }

  /** Points `ref` at `sha`, creating the ref if needed. */
  async updateRef(ref: string, sha: string): Promise<void> {
    await this.git(["update-ref", ref, sha]);
  }

  /** Deletes every ref whose name starts with `prefix`, such as `refs/larkcode/answer-key/stages/`. */
  async deleteRefs(prefix: string): Promise<void> {
    const refs = await this.git(["for-each-ref", "--format=%(refname)", prefix]);
    const lines = refs
      .split("\n")
      .filter((ref) => ref !== "")
      .map((ref) => `delete ${ref}`);
    if (lines.length > 0) await this.git(["update-ref", "--stdin"], { input: `${lines.join("\n")}\n` });
  }

  /**
   * Lines that match the extended regular expression `pattern`, ignoring case, in the text files under `paths` (relative
   * to `cwd`, POSIX, taken literally; empty: every file below `cwd`). Searches commit `sha`, or the working tree
   * (tracked and untracked files, minus ignored ones) when `sha` is undefined. At most `maxPerFile` matches per file.
   * @throws Error when git fails, such as for a pattern that isn't a valid regular expression.
   */
  async grep(options: {
    pattern: string;
    sha?: string;
    paths: readonly string[];
    maxPerFile: number;
  }): Promise<GrepMatch[]> {
    const { pattern, sha, paths, maxPerFile } = options;
    const pathspecs = paths.length === 0 ? ["."] : paths.map((path) => `:(literal)${path}`);
    const args = [
      "grep",
      "-z",
      "-n",
      "-I",
      "-i",
      "-E",
      `--max-count=${maxPerFile}`,
      ...(sha === undefined ? ["--untracked"] : []),
      "-e",
      pattern,
      ...(sha === undefined ? [] : [sha]),
      "--",
      ...pathspecs,
    ];
    const result = await this.tryGit(args);
    // Exit code 1 means nothing matched.
    if (result.exitCode === 1) return [];
    if (result.exitCode !== 0) throw gitFailure(args, result);
    const prefix = sha === undefined ? "" : `${sha}:`;
    return result.stdout.split("\n").flatMap((line) => {
      const [path, lineNumber, ...text] = line.split("\0");
      if (path === undefined || lineNumber === undefined || text.length === 0) return [];
      return [{ path: path.slice(prefix.length), line: Number(lineNumber), text: text.join("\0") }];
    });
  }

  /**
   * The text of `path` (relative to `cwd`, POSIX) as committed in `sha`. A binary file has none, so a short stand-in
   * that names its blob comes back instead (see `isBinaryStandIn`), which `commitFiles` turns back into the file.
   */
  async showFile(sha: string, path: string): Promise<string> {
    // "<rev>:./<path>" resolves the path relative to cwd rather than to the repository's top.
    const args = ["cat-file", "blob", `${sha}:./${path}`];
    const result = await this.tryGit(args);
    if (result.exitCode !== 0) throw gitFailure(args, result);
    if (!result.stdout.includes("\0")) return result.stdout;
    return binaryStandIn(await this.git(["rev-parse", "--verify", `${sha}:./${path}`]));
  }

  /** The bytes of `path` (relative to `cwd`, POSIX) as committed in `sha`. */
  async readFileBytes(sha: string, path: string): Promise<Buffer> {
    const args = ["cat-file", "blob", `${sha}:./${path}`];
    // latin1 maps every byte to one character and back.
    const result = await this.tryGit(args, { encoding: "latin1" });
    if (result.exitCode !== 0) throw gitFailure(args, result);
    return Buffer.from(result.stdout, "latin1");
  }

  /** The text of `path` in commit `sha`, or undefined when the commit has no such file. Paths are as for `showFile`. */
  async tryShowFile(sha: string, path: string): Promise<string | undefined> {
    return (await this.treeFiles(sha)).has(path) ? this.showFile(sha, path) : undefined;
  }

  /**
   * The blob id of `path` (relative to `cwd`, POSIX) in commit `sha`, or undefined when the commit has no such file.
   * Comparing blob ids, rather than text, compares files the way git does.
   */
  async blobId(sha: string, path: string): Promise<string | undefined> {
    const result = await this.tryGit(["rev-parse", "--verify", "--quiet", `${sha}:./${path}`]);
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  }

  /**
   * The blob id git would store for the working-tree file at `path` (relative to `cwd`, POSIX), or undefined when
   * there is no such file. Git's input filters apply, so a file that differs from a commit only in the line endings
   * `core.autocrlf` or `.gitattributes` convert has the same id as the commit's blob.
   */
  async workingBlobId(path: string): Promise<string | undefined> {
    try {
      await lstat(join(this.cwd, ...path.split("/")));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return undefined;
      throw err;
    }
    // An env file is compared as LarkCode keeps it: with its values hidden, the way a checkpoint stores it.
    if (isEnvFile(path)) {
      const hidden = (await readHiddenEnvFile(this.cwd, path)) ?? "";
      return this.git(["hash-object", "--no-filters", "--stdin"], { input: hidden });
    }
    return this.git(["hash-object", "--", path]);
  }

  /**
   * Whether the trees of two commits differ within `pathspec` (relative to `cwd`), such as
   * `[".", ":(exclude).harness"]` for the project without LarkCode's own state.
   */
  async hasChanges(from: string, to: string, pathspec: readonly string[]): Promise<boolean> {
    const args = ["diff", "--quiet", "--no-ext-diff", "--no-renames", from, to, "--", ...pathspec];
    const result = await this.tryGit(args);
    if (result.exitCode === 0) return false;
    if (result.exitCode === 1) return true;
    throw gitFailure(args, result);
  }

  /** The files that differ between two commits within `pathspec`, as POSIX paths relative to `cwd`. */
  async changedFiles(from: string, to: string, pathspec: readonly string[]): Promise<string[]> {
    const listing = await this.git([
      "diff",
      "-z",
      "--name-only",
      "--no-renames",
      "--relative",
      from,
      to,
      "--",
      ...pathspec,
    ]);
    return listing.split("\0").filter((path) => path !== "");
  }

  /** A unified diff between two commits within `pathspec`, with paths relative to `cwd`. Empty when nothing differs. */
  async diff(from: string, to: string, pathspec: readonly string[]): Promise<string> {
    const args = ["diff", "--no-color", "--no-ext-diff", "--no-renames", "--relative", from, to, "--", ...pathspec];
    const text = await this.git(args);
    // git() trims its output; a unified diff ends with a newline.
    return text === "" ? "" : `${text}\n`;
  }

  /** Where `cwd` sits below the repository's top, with a trailing slash, or "" at the top itself. */
  async prefix(): Promise<string> {
    return (await this.paths()).prefix;
  }

  /** The repository's git folder, top and `cwd`'s prefix, from one git call made the first time they're needed. */
  private paths(): Promise<RepoPaths> {
    this.repoPaths ??= this.git(["rev-parse", "--absolute-git-dir", "--show-toplevel", "--show-prefix"]).then(
      (output) => {
        // git() trims the output, which drops the prefix's line when it is empty.
        const [gitDir = "", top = "", prefix = ""] = output.split(/\r?\n/);
        return { gitDir, top, prefix };
      },
    );
    // Don't keep a failure: the folder may become a repository later in the helper's life (see init()).
    this.repoPaths.catch(() => {
      this.repoPaths = undefined;
    });
    return this.repoPaths;
  }

  /**
   * Lines added plus lines removed between two commits, within `pathspec` if given (relative to `cwd`). Binary files
   * count as one line each.
   */
  async changedLines(from: string, to: string, pathspec: readonly string[] = []): Promise<number> {
    return (await this.chunkLines(from, to, pathspec)).total;
  }

  /** `changedLines`, with the share in test files (see `isTestFile`) counted separately. */
  async chunkLines(from: string, to: string, pathspec: readonly string[] = []): Promise<ChunkLines> {
    const args = ["diff", "--numstat", "--no-renames", from, to];
    const stat = await this.git(pathspec.length > 0 ? [...args, "--relative", "--", ...pathspec] : args);
    const lines: ChunkLines = { total: 0, tests: 0 };
    for (const row of stat.split("\n").filter((line) => line !== "")) {
      const [added = "", deleted = "", path = ""] = row.split("\t");
      const count = added === "-" ? 1 : Number(added) + Number(deleted);
      lines.total += count;
      if (isTestFile(path)) lines.tests += count;
    }
    return lines;
  }

  /** Checks out `sha` (detached) in a new linked worktree at `path`, which must be missing or empty. */
  async addWorktree(path: string, sha: string): Promise<void> {
    await this.git(["worktree", "add", "--detach", path, sha]);
  }

  /** Removes a worktree made by `addWorktree`, even with changes in it, and forgets it. */
  async removeWorktree(path: string): Promise<void> {
    await this.git(["worktree", "remove", "--force", path]);
  }

  /**
   * In a worktree, switches to `sha` and removes untracked files left from the last checkout. Ignored files, such as
   * installed dependencies, are kept so setup doesn't need to run again, and so is what tools
   * installed and built (see `dependencyFolders`) while the project's `.gitignore` doesn't name it yet: without it every
   * check of a new project would compile or install all its packages again.
   */
  async checkoutClean(sha: string): Promise<void> {
    await this.git(["checkout", "--quiet", "--detach", "--force", sha]);
    const kept = await this.untrackedDependencyFolders();
    await this.git(["clean", "-fdq", ...kept.flatMap((folder) => ["-e", `/${escapedPattern(folder)}/`])]);
  }

  /**
   * The files in commit `sha` below `cwd`, by path relative to `cwd`. A step asks about the same commits many times
   * over, and a commit never changes, so the latest few are kept. A ref's name can come to mean another commit, so only
   * those asked for by full id are.
   */
  private treeFiles(sha: string): Promise<ReadonlyMap<string, TreeEntry>> {
    const kept = this.treeListings.get(sha);
    if (kept) return kept;
    const files = this.readTreeFiles(sha);
    if (!FULL_SHA.test(sha)) return files;
    this.treeListings.set(sha, files);
    files.catch(() => this.treeListings.delete(sha));
    const oldest = this.treeListings.keys().next();
    if (this.treeListings.size > MAX_TREE_LISTINGS && !oldest.done) this.treeListings.delete(oldest.value);
    return files;
  }

  private async readTreeFiles(sha: string): Promise<ReadonlyMap<string, TreeEntry>> {
    const files = new Map<string, TreeEntry>();
    for (const entry of (await this.git(["ls-tree", "-r", "-z", sha])).split("\0")) {
      // Each entry is "<mode> <type> <object>\t<path>".
      const tab = entry.indexOf("\t");
      const [mode, type, blob] = entry.slice(0, Math.max(tab, 0)).split(" ");
      // Files only: a submodule or nested repository is a "commit" entry, with no text to read.
      if (type === "blob" && mode !== undefined && blob !== undefined) files.set(entry.slice(tab + 1), { mode, blob });
    }
    return files;
  }

  /** Use the user's git identity when they have one; otherwise commit as LarkCode rather than fail. */
  private identityEnv(): Promise<Record<string, string>> {
    this.identity ??= this.readIdentityEnv();
    this.identity.catch(() => {
      this.identity = undefined;
    });
    return this.identity;
  }

  private async readIdentityEnv(): Promise<Record<string, string>> {
    const { name, email } = await this.configuredIdentity();
    const env: Record<string, string> = {};
    if (!process.env.GIT_AUTHOR_NAME && !process.env.GIT_COMMITTER_NAME && !name) {
      env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = FALLBACK_IDENTITY.name;
    }
    if (!process.env.GIT_AUTHOR_EMAIL && !process.env.GIT_COMMITTER_EMAIL && !email) {
      env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = FALLBACK_IDENTITY.email;
    }
    return env;
  }

  /** The user's configured `user.name` and `user.email`, read with one git call. */
  private async configuredIdentity(): Promise<{ name?: string; email?: string }> {
    const args = ["config", "--get-regexp", "^user\\.(name|email)$"];
    const result = await this.tryGit(args);
    if (result.exitCode === 1) return {}; // neither is set
    if (result.exitCode !== 0) throw gitFailure(args, result);
    const values = new Map<string, string>();
    for (const line of result.stdout.split(/\r?\n/)) {
      // Each line is "<key> <value>"; a key set more than once is listed each time, and the last one wins, as with --get.
      const space = line.indexOf(" ");
      const key = space === -1 ? line : line.slice(0, space);
      const value = space === -1 ? "" : line.slice(space + 1).trim();
      if (key !== "") values.set(key.toLowerCase(), value);
    }
    return { name: values.get("user.name") || undefined, email: values.get("user.email") || undefined };
  }

  /** Runs git and returns trimmed stdout, throwing on a non-zero exit. */
  private async git(args: string[], extra: GitCallOptions = {}): Promise<string> {
    const result = await this.tryGit(args, extra);
    if (result.exitCode !== 0) throw gitFailure(args, result);
    return result.stdout.trim();
  }

  /** Runs git and reports its exit code instead of throwing on failure. */
  private async tryGit(args: string[], extra: GitCallOptions = {}): Promise<GitResult> {
    let moved = legacyRefsMovedIn.get(this.cwd);
    if (!moved) {
      moved = this.moveLegacyRefs();
      legacyRefsMovedIn.set(this.cwd, moved);
      // Try again next time if the move threw, rather than skip it for the rest of the process.
      moved.catch(() => legacyRefsMovedIn.delete(this.cwd));
    }
    await moved;
    return this.runGit(args, extra);
  }

  private runGit(args: string[], extra: GitCallOptions = {}): Promise<GitResult> {
    return runGit(args, {
      cwd: extra.cwd ?? this.cwd,
      env: { ...process.env, ...extra.env },
      signal: this.options.signal,
      timeoutMs: this.options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
      input: extra.input,
      encoding: extra.encoding ?? "utf8",
    });
  }

  /**
   * Moves refs written before the rename (under `LEGACY_REF_ROOT`) to the same names under `REF_ROOT`, in one
   * transaction, before this helper's first git command. A ref that already exists under the new name wins, and the
   * old one is just removed. Outside a repository, or if git refuses, nothing changes and the old refs stay put.
   */
  private async moveLegacyRefs(): Promise<void> {
    const listing = await this.runGit(["for-each-ref", "--format=%(objectname) %(refname)", LEGACY_REF_ROOT, REF_ROOT]);
    if (listing.exitCode !== 0) return;
    const refs = parseRefList(listing.stdout);
    const legacy = refs.filter(({ ref }) => ref.startsWith(LEGACY_REF_ROOT));
    if (legacy.length === 0) return;
    const existing = new Set(refs.filter(({ ref }) => ref.startsWith(REF_ROOT)).map(({ ref }) => ref));
    const lines: string[] = [];
    for (const { sha, ref } of legacy) {
      const renamed = `${REF_ROOT}${ref.slice(LEGACY_REF_ROOT.length)}`;
      if (!existing.has(renamed)) lines.push(`create ${renamed} ${sha}`);
      lines.push(`delete ${ref} ${sha}`);
    }
    await this.runGit(["update-ref", "--stdin"], { input: `${lines.join("\n")}\n` });
  }
}

/** Every regular file below `dir`, as POSIX paths relative to it, or none when there is no such folder. */
async function filesBelow(dir: string): Promise<string[]> {
  const files: string[] = [];
  const visit = async (folder: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(join(dir, ...folder.split("/").filter((part) => part !== "")), { withFileTypes: true });
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return;
      throw err;
    }
    for (const entry of entries) {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  await visit("");
  return files.sort();
}

/**
 * The env files (see `isEnvFile`) on disk below `dir`, relative to it: in `dir` itself and in each folder that holds
 * one of `listed`. Read from disk, since git usually ignores them; LarkCode's state and `.git` folders are skipped, and
 * so is a symbolic link, which could point anywhere.
 */
async function envFilesIn(dir: string, listed: readonly string[]): Promise<string[]> {
  const folders = new Set([""]);
  for (const path of listed) {
    const slash = path.lastIndexOf("/");
    if (slash > 0) folders.add(path.slice(0, slash));
  }
  const found: string[] = [];
  for (const folder of folders) {
    if (folder.split("/").some((part) => part === ".git") || folder.split("/")[0] === HARNESS_DIR) continue;
    let entries: Dirent[];
    try {
      entries = await readdir(join(dir, ...folder.split("/").filter((part) => part !== "")), { withFileTypes: true });
    } catch (err) {
      if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) continue;
      throw err;
    }
    for (const entry of entries) {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isFile() && isEnvFile(path)) found.push(path);
    }
  }
  return found.sort();
}

function splitNul(listing: string): string[] {
  return listing.split("\0").filter((path) => path !== "");
}

/** Parses `for-each-ref --format="%(objectname) %(refname)"` output. */
function parseRefList(stdout: string): { sha: string; ref: string }[] {
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const space = line.indexOf(" ");
      return { sha: line.slice(0, space), ref: line.slice(space + 1) };
    });
}

/**
 * Start from the real index so unchanged files don't need re-hashing. A fresh repo has no index yet. The copy keeps the
 * index's time: git reads a file again when it is as new as the index, and by a newer copy it would miss a change of
 * the same length made right after the user's `git add`.
 */
async function copyRealIndex(from: string, to: string): Promise<void> {
  try {
    const { mtimeMs } = await stat(from);
    await copyFile(from, to);
    // Whole seconds, rounded down: too old only means that a few more files are read.
    const seconds = Math.floor(mtimeMs / 1000);
    await utimes(to, seconds, seconds);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) throw err;
  }
}

function gitFailure(args: string[], result: GitResult): LarkCodeError {
  const detail = result.stderr.trim() || result.stdout.trim() || "no output";
  return new LarkCodeError(t`git ${args[0]} failed (exit ${result.exitCode}): ${detail}`);
}

/** How one git process runs. */
interface RunGitOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal | undefined;
  timeoutMs: number;
  input: string | Uint8Array | undefined;
  encoding: BufferEncoding;
}

/**
 * Spawns git with an argument array (no shell), once a slot in `gitProcesses` is free. Resolves with the exit code for normal failures and rejects
 * only when git couldn't run, timed out, or was aborted.
 */
function runGit(args: string[], options: RunGitOptions): Promise<GitResult> {
  return gitProcesses.run(() => spawnGit(args, options));
}

function spawnGit(args: string[], options: RunGitOptions): Promise<GitResult> {
  const { cwd, env, signal, timeoutMs, input, encoding } = options;
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      { cwd, env, signal, encoding, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve({ exitCode: 0, stdout, stderr });
        if (typeof err.code === "number") return resolve({ exitCode: err.code, stdout, stderr });
        if (hasErrorCode(err, "ENOENT")) {
          const message = t`Could not run git in ${cwd}. Check that git is installed and on PATH, and that the folder exists.`;
          return reject(new LarkCodeError(message, { cause: err }));
        }
        if (err.killed && !signal?.aborted) {
          return reject(new LarkCodeError(t`git ${args[0]} timed out after ${timeoutMs} ms`, { cause: err }));
        }
        reject(err);
      },
    );
    // Always close stdin, so a command that reads it never waits for input that isn't coming.
    child.stdin?.end(input);
  });
}

/** Whether anything (a file, folder or link) is at `path`. */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return false;
    throw err;
  }
}

/** `path` as a `.gitignore` pattern that matches only itself. */
function escapedPattern(path: string): string {
  return path.replace(/[\\*?[\]!# ]/g, "\\$&");
}
