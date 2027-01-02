import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { t } from "@larkcode/i18n";
import { ChunkIdSchema } from "@larkcode/schema";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { isEnvFile } from "./env-files.js";
import { LarkCodeError } from "./errors.js";
import { type FileChange, GitHelper, type PathChange, type TreeEntry } from "./git.js";
import { assertNotReadOnly } from "./read-only.js";
import { HarnessStore } from "./store.js";

/** The trailer that marks a commit as an approved chunk, with the chunk's id as its value. */
export const CHUNK_TRAILER = "LarkCode-Chunk";

/** The trailer that marks a commit as undoing (some of) a chunk commit, with that commit's sha as its value. */
export const REVERTS_TRAILER = "LarkCode-Reverts";

/** How far back in the branch's history `listChunkCommits` looks. */
const HISTORY_LIMIT = 500;

/** What committing an approved chunk did. */
export type ChunkCommitResult =
  | { outcome: "committed"; sha: string; files: string[] }
  /** The chunk changed nothing that isn't already in HEAD, such as a chunk approved again after going back. */
  | { outcome: "unchanged" }
  /** Committing would get in the way of something the user is doing in git, such as a merge. */
  | { outcome: "skipped"; reason: string };

/** A file a chunk commit changed. */
export interface ChunkCommitFile extends FileChange {
  /** True once a later LarkCode revert on the branch undid this file's change. */
  reverted: boolean;
}

/** An approved chunk's commit on the current branch. */
export interface ChunkCommit {
  sha: string;
  /** The commit before it, which `revertChunkCommit` puts the files back to; undefined for a repository's first. */
  parent: string | undefined;
  chunkId: string;
  /** The commit's subject: the chunk's title. */
  title: string;
  /** The author date, ISO 8601. */
  date: string;
  /** The project files it changed (relative to the project root, POSIX); LarkCode's own state is never committed. */
  files: ChunkCommitFile[];
  /** How much of it later reverts undid. */
  reverted: "none" | "some" | "all";
}

/** What `revertChunkCommit` did. */
export interface ChunkRevert {
  /** The new commit that undoes the change. */
  sha: string;
  /** The files it changed back, relative to the project root. */
  files: string[];
}

/** The message of an approved chunk's commit: the chunk's title as the subject, and the chunk id as a trailer. */
export function chunkCommitMessage(chunkId: string, title: string): string {
  return `${capitalized(title)}\n\n${CHUNK_TRAILER}: ${chunkId}\n`;
}

/**
 * Commits an approved chunk on the user's current branch: every project file (not LarkCode's state) that differs
 * between `fromSha` (the checkpoint before the chunk) and `toSha` (the approval checkpoint), with its content at
 * `toSha`. That is the chunk plus any edits the user made since the last approval. Other changes in the working tree,
 * and whatever the user has staged, stay out of the commit. The working tree already holds these files, so it isn't
 * touched. Skipped while git is in the middle of a merge, rebase or similar.
 */
export async function commitApprovedChunk(
  git: GitHelper,
  options: { fromSha: string; toSha: string; chunkId: string; title: string },
): Promise<ChunkCommitResult> {
  const { fromSha, toSha, chunkId, title } = options;
  const operation = await git.operationInProgress();
  if (operation) return { outcome: "skipped", reason: t`git is in the middle of ${operation}` };
  // Env files stay out: LarkCode only keeps them with their values hidden, and they hold the user's secrets.
  const files = (await git.changedFiles(fromSha, toSha, PROJECT_PATHSPEC)).filter((file) => !isEnvFile(file));
  if (files.length === 0) return { outcome: "unchanged" };
  const paths = await git.fromTop(files);
  const entries = await git.treeEntries(toSha, paths);
  const changes = paths.map((path) => ({ path, entry: entries.get(path) }));
  const sha = await git.commitOnHead({ changes, message: chunkCommitMessage(chunkId, title) });
  return sha === undefined ? { outcome: "unchanged" } : { outcome: "committed", sha, files };
}

/**
 * The approved chunks' commits on the current branch, newest first, each with the files it changed and which of them
 * later LarkCode reverts undid. Empty outside a repository or before the first commit.
 */
export async function listChunkCommits(projectRoot: string): Promise<ChunkCommit[]> {
  const git = new GitHelper(resolve(projectRoot));
  if (!(await git.isRepo())) return [];
  const commits = await git.recentCommits({ limit: HISTORY_LIMIT, trailers: [CHUNK_TRAILER, REVERTS_TRAILER] });
  const revertedFiles = new Map<string, Set<string>>();
  const chunkCommits: ChunkCommit[] = [];
  // One git call per LarkCode commit, in order, rather than hundreds at once.
  for (const commit of commits) {
    const revertsSha = commit.trailers[REVERTS_TRAILER];
    const chunkId = commit.trailers[CHUNK_TRAILER];
    if (revertsSha === undefined && chunkId === undefined) continue;
    const changes = await git.commitChanges(commit.sha, PROJECT_PATHSPEC);
    if (revertsSha !== undefined) {
      const files = revertedFiles.get(revertsSha) ?? new Set<string>();
      for (const change of changes) files.add(change.path);
      revertedFiles.set(revertsSha, files);
    }
    // A hand-written trailer that isn't a chunk id doesn't make a commit one of ours.
    if (chunkId === undefined || !ChunkIdSchema.safeParse(chunkId).success) continue;
    // Newest first, so every revert of this commit has already been seen.
    const undone = revertedFiles.get(commit.sha) ?? new Set<string>();
    const files = changes.map((change) => ({ ...change, reverted: undone.has(change.path) }));
    const revertedCount = files.filter((file) => file.reverted).length;
    chunkCommits.push({
      sha: commit.sha,
      parent: commit.parent,
      chunkId,
      title: commit.subject,
      date: commit.date,
      files,
      reverted: revertedCount === 0 ? "none" : revertedCount === files.length ? "all" : "some",
    });
  }
  return chunkCommits;
}

/**
 * Undoes a chunk commit, or only some of its files, with a new commit on the current branch (history is never
 * rewritten), and writes the files back in the working tree. A file later commits changed again gets the chunk's
 * change taken out of it with a three-way merge, keeping the later changes. `commit` is a chunk commit's sha, or an
 * unambiguous prefix of at least 4 characters.
 * @throws LarkCodeError when the commit isn't a chunk commit on this branch, a file isn't one it changed, a file has
 * uncommitted changes, later changes conflict with undoing it, it is already undone, or git is mid-merge or similar.
 */
export async function revertChunkCommit(
  projectRoot: string,
  options: { commit: string; files?: readonly string[] },
): Promise<ChunkRevert> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  if (await store.exists()) await assertNotReadOnly(store, t`revert a chunk`);
  const git = new GitHelper(root);
  const commit = findCommit(await listChunkCommits(root), options.commit);
  const operation = await git.operationInProgress();
  if (operation) throw new LarkCodeError(t`git is in the middle of ${operation}. Finish or abort it, then try again.`);

  const files = options.files ?? commit.files.map((file) => file.path);
  const unknown = files.filter((path) => !commit.files.some((file) => file.path === path));
  if (unknown.length > 0) {
    throw new LarkCodeError(
      t`"${commit.title}" didn't change ${unknown.join(", ")}, so there is nothing to revert there.`,
    );
  }
  const dirty = await uncommittedFiles(git, files);
  if (dirty.length > 0) {
    throw new LarkCodeError(
      t`${dirty.join(", ")} ${dirty.length === 1 ? "has" : "have"} changes that aren't committed yet. Approve or undo the chunk you're on (or commit or discard those changes) first, then revert.`,
    );
  }

  const changes = await revertChanges(git, commit, files);
  if (changes.conflicts.length > 0) {
    throw new LarkCodeError(
      t`Later changes to ${changes.conflicts.join(", ")} overlap "${commit.title}", so LarkCode can't take it out cleanly. Change those files by hand instead.`,
    );
  }
  if (changes.paths.length === 0) throw new LarkCodeError(t`"${commit.title}" is already reverted there.`);

  const message = revertMessage(commit, changes.paths.length === commit.files.length ? undefined : changes.paths);
  const sha = await git.commitOnHead({ changes: changes.paths.map((p) => p.change), message });
  if (sha === undefined) throw new LarkCodeError(t`"${commit.title}" is already reverted there.`);
  const restored = changes.paths.filter((p) => p.change.entry !== undefined).map((p) => p.path);
  const removed = changes.paths.filter((p) => p.change.entry === undefined).map((p) => p.path);
  await git.checkoutFromIndex(restored);
  await Promise.all(removed.map((path) => rm(join(root, ...path.split("/")), { force: true })));
  return { sha, files: changes.paths.map((p) => p.path) };
}

/** The chunk commit `ref` names: its full sha or an unambiguous prefix. */
function findCommit(commits: readonly ChunkCommit[], ref: string): ChunkCommit {
  const wanted = ref.trim().toLowerCase();
  const matches = wanted.length >= 4 ? commits.filter((commit) => commit.sha.startsWith(wanted)) : [];
  const [match] = matches;
  if (match && matches.length === 1) return match;
  if (matches.length > 1) throw new LarkCodeError(t`${ref} matches more than one chunk commit. Use more of the sha.`);
  throw new LarkCodeError(
    t`${ref} isn't one of LarkCode's chunk commits on this branch. See them with "larkcode history".`,
  );
}

/** Which of `files` (relative to the project root) differ in the working tree from HEAD. */
async function uncommittedFiles(git: GitHelper, files: readonly string[]): Promise<string[]> {
  const [head, topPaths] = await Promise.all([git.headSha(), git.fromTop(files)]);
  const headEntries = head ? await git.treeEntries(head, topPaths) : new Map<string, TreeEntry>();
  const working = await Promise.all(files.map((path) => git.workingBlobId(path)));
  return files.filter((_, i) => working[i] !== headEntries.get(topPaths[i] ?? "")?.blob);
}

/** One file's revert: the path relative to the project root, and the change from the repository's top. */
interface FileRevert {
  path: string;
  change: PathChange;
}

/**
 * What undoing `commit` in `files` changes in HEAD: each file still as the commit left it goes back to its parent's
 * version, one changed again since gets a three-way merge, and one already back is left out. Files where the merge
 * conflicts, or where the commit or a later one added or deleted the file, are listed as conflicts instead.
 */
async function revertChanges(
  git: GitHelper,
  commit: ChunkCommit,
  files: readonly string[],
): Promise<{ paths: FileRevert[]; conflicts: string[] }> {
  const head = await git.headSha();
  const topPaths = await git.fromTop(files);
  const [before, after, current] = await Promise.all([
    commit.parent ? git.treeEntries(commit.parent, topPaths) : new Map<string, TreeEntry>(),
    git.treeEntries(commit.sha, topPaths),
    head ? git.treeEntries(head, topPaths) : new Map<string, TreeEntry>(),
  ]);
  const paths: FileRevert[] = [];
  const conflicts: string[] = [];
  for (const [i, path] of files.entries()) {
    const top = topPaths[i] ?? path;
    const [was, chunk, now] = [before.get(top), after.get(top), current.get(top)];
    if (sameEntry(now, was)) continue;
    if (sameEntry(now, chunk)) {
      paths.push({ path, change: { path: top, entry: was } });
      continue;
    }
    if (!was || !chunk || !now) {
      conflicts.push(path);
      continue;
    }
    const [currentText, chunkText, beforeText] = await Promise.all([
      git.readBlob(now.blob),
      git.readBlob(chunk.blob),
      git.readBlob(was.blob),
    ]);
    const merged = await git.mergeText({ current: currentText, base: chunkText, other: beforeText });
    if (merged === undefined) {
      conflicts.push(path);
      continue;
    }
    paths.push({ path, change: { path: top, entry: { mode: now.mode, blob: await git.writeBlob(merged) } } });
  }
  return { paths, conflicts };
}

/** The message of a revert commit: which chunk, which files when not all of them, and the reverted sha as a trailer. */
function revertMessage(commit: ChunkCommit, files: readonly FileRevert[] | undefined): string {
  const where = files === undefined ? "" : files.length === 1 ? ` in ${files[0]?.path}` : ` in ${files.length} files`;
  const listed = files === undefined ? "" : `\n\n${files.map((file) => `- ${file.path}`).join("\n")}`;
  return (
    `Revert "${commit.title}"${where}\n\nThis undoes LarkCode chunk ${commit.chunkId} ` +
    `(${commit.sha.slice(0, 12)}).${listed}\n\n${REVERTS_TRAILER}: ${commit.sha}\n`
  );
}

function sameEntry(a: TreeEntry | undefined, b: TreeEntry | undefined): boolean {
  return a?.blob === b?.blob && (a === undefined || a.mode === b?.mode);
}

function capitalized(text: string): string {
  const trimmed = text.trim();
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}
