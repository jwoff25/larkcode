import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Cursor, Phase } from "@larkcode/schema";
import { budgetedLines, chunkLineLimit } from "./chunk-plan.js";
import { currentChunk } from "./chunk-state.js";
import { hasErrorCode } from "./errors.js";
import { GitHelper } from "./git.js";
import { nextStepHint } from "./phases.js";
import { isReadOnly, readOnlyMessage } from "./read-only.js";
import { workingTreeReader } from "./snapshot.js";
import { HARNESS_DIR, HARNESS_FILES, HarnessStore } from "./store.js";

/** Whether an agent may make a write, and why not when it may not. */
export type WriteDecision = { allowed: true } | { allowed: false; reason: string };

/** A write an agent is about to make in its own tool, such as Claude Code's Edit or Write. */
export interface ProposedWrite {
  /** Absolute path of the file. */
  path: string;
  /** The file's full contents after the write, or undefined when the tool doesn't say (the budget isn't checked). */
  content?: string;
}

/** Phases in which the current chunk is in the user's files and they may change it. */
export const CHUNK_EDIT_PHASES: readonly Phase[] = ["AWAIT_DECISION", "QUIZ", "VERIFY", "RECONCILE"];

/**
 * The project folder at or above `start` that has a `.harness/`, or undefined when there is none, so an agent tool's
 * hook does nothing outside LarkCode projects.
 */
export async function findHarnessRoot(start: string): Promise<string | undefined> {
  let dir = resolve(start);
  for (;;) {
    if (await new HarnessStore(dir).exists()) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Decides whether an agent working in `.harness` mode may make `write` in the project at `root` (PLAN.md section 8).
 * Files outside the project are not LarkCode's business. Inside it, LarkCode's own state changes only through
 * `larkcode` commands, except `conventions.md` and, while it is being reviewed, `spec.md`. Project files may change
 * only while a chunk waits for the user (and freely once the plan is done), only in the chunk's files, and only up
 * to the chunk's line budget on top of the chunk as presented. A write that shrinks an over-budget change is
 * allowed, so the user can always back out of one. In explain mode nothing in the project may change.
 */
export async function checkWrite(root: string, write: ProposedWrite): Promise<WriteDecision> {
  const realRoot = await realpath(root);
  const path = await projectPath(realRoot, write.path);
  if (path === undefined) return { allowed: true };
  const store = new HarnessStore(realRoot);
  if (await isReadOnly(store)) return { allowed: false, reason: readOnlyMessage(`edit ${path}`) };
  const cursor = await store.readCursor();
  if (path === HARNESS_DIR || path.startsWith(`${HARNESS_DIR}/`)) return harnessFileDecision(path, cursor.phase);
  if (cursor.phase === "DONE") return { allowed: true };
  if (!CHUNK_EDIT_PHASES.includes(cursor.phase)) {
    return {
      allowed: false,
      reason:
        `No chunk is open for editing: the LarkCode session is at ${cursor.phase}. LarkCode writes the code itself, ` +
        `one chunk at a time, so don't write project files ahead of it. ${nextStepHint(cursor.phase)}`,
    };
  }
  return await chunkEditDecision(realRoot, store, cursor, { path, content: write.content });
}

/** `conventions.md` is always the user's to edit, and `spec.md` while it waits for approval; nothing else is. */
function harnessFileDecision(path: string, phase: Phase): WriteDecision {
  if (path === `${HARNESS_DIR}/${HARNESS_FILES.conventions}`) return { allowed: true };
  if (path === `${HARNESS_DIR}/${HARNESS_FILES.spec}` && phase === "SPEC_REVIEW") return { allowed: true };
  return {
    allowed: false,
    reason:
      `${path} is LarkCode's own state and changes only through larkcode commands (run "larkcode status" to see ` +
      "what to do next). You may edit .harness/conventions.md at any time, and .harness/spec.md while the spec is " +
      "being reviewed.",
  };
}

async function chunkEditDecision(
  root: string,
  store: HarnessStore,
  cursor: Cursor,
  write: { path: string; content?: string },
): Promise<WriteDecision> {
  const [plan, config] = await Promise.all([store.readPlan(), store.readConfig()]);
  const { planChunk } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  const files = [...new Set([...planChunk.files, ...chunk.changes.map((change) => change.file)])];
  const label = `the current chunk ("${planChunk.title}")`;
  if (!files.includes(write.path)) {
    return {
      allowed: false,
      reason:
        `${write.path} isn't part of ${label}, which changes only ${files.join(", ")}. Keep edits to the current ` +
        'chunk\'s files; later chunks will add the rest. Run "larkcode status" to see where the session is.',
    };
  }
  if (write.content === undefined) return { allowed: true };

  const limit = chunkLineLimit(planChunk, config.budget);
  const git = new GitHelper(root);
  const read = workingTreeReader(root);
  const current = await Promise.all(files.map(async (path) => ({ path, content: await read(path) })));
  const before = await linesOnTopOf(git, chunk.appliedSha, files, current);
  const after = await linesOnTopOf(
    git,
    chunk.appliedSha,
    files,
    current.map((file) => (file.path === write.path ? { path: file.path, content: write.content } : file)),
  );
  if (after <= limit || after <= before) return { allowed: true };
  return {
    allowed: false,
    reason:
      `This edit would make ${after} changed lines on top of ${label} as LarkCode presented it, over the chunk ` +
      `budget of ${limit}. Make a smaller change. For a bigger change of direction, edit the files yourself and ` +
      'run "larkcode approve" (LarkCode reviews the edits and updates the plan), or "larkcode reject" for a ' +
      "different approach.",
  };
}

/**
 * Lines added plus removed in `files`, outside test files, between `appliedSha` and `contents` (a file whose content
 * is undefined is left as it was in `appliedSha`, since git's objects can't record a removal this way).
 */
async function linesOnTopOf(
  git: GitHelper,
  appliedSha: string,
  files: readonly string[],
  contents: readonly { path: string; content: string | undefined }[],
): Promise<number> {
  const written = contents.flatMap((file) => (file.content === undefined ? [] : [{ ...file, content: file.content }]));
  const sha = await git.commitFiles({ base: appliedSha, files: written, message: "LarkCode: proposed edit" });
  return budgetedLines(await git.chunkLines(appliedSha, sha, files));
}

/**
 * `path` relative to `root` in POSIX form, or undefined when it is outside the project. Symbolic links in the part
 * of the path that exists are resolved first, so a temp folder reached through a link (as on macOS) still matches.
 */
async function projectPath(realRoot: string, path: string): Promise<string | undefined> {
  const absolute = await realpathOfNearest(resolve(realRoot, path));
  const rel = relative(realRoot, absolute);
  if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) return undefined;
  return rel.split(sep).join("/");
}

/** `path` with its longest existing prefix resolved through `realpath`, and the missing rest appended unchanged. */
async function realpathOfNearest(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT") && !hasErrorCode(err, "ENOTDIR")) throw err;
    const parent = dirname(path);
    if (parent === path) return path;
    return join(await realpathOfNearest(parent), basename(path));
  }
}
