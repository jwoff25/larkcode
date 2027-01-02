import { readdir } from "node:fs/promises";
import { t } from "@larkcode/i18n";
import {
  type ChunkId,
  ChunkIdSchema,
  type Cursor,
  type HarnessProblem,
  type HarnessRepair,
  type Phase,
  type Plan,
} from "@larkcode/schema";
import { errorMessage, HarnessValidationError, hasErrorCode } from "./errors.js";
import { HARNESS_FILES, HarnessStore, parseLogLines } from "./store.js";

/** Phases in which the current chunk is applied and its `chunk.json` is needed. */
const PRESENTED_PHASES: readonly Phase[] = ["PRESENT", "QUIZ", "VERIFY", "AWAIT_DECISION", "RECONCILE"];
const REPLAN_PHASES: readonly Phase[] = ["REPLAN", "REPLAN_REVIEW"];

/**
 * Checks every file in the project's state folder against its schema, and that the files agree with each other
 * (the cursor's chunk is in the plan, a review waits at RECONCILE). Returns nothing when all is well, and never
 * throws for a bad file: that is a problem in the list. Changes nothing. `dir` checks a copy of the state instead.
 */
export async function checkHarness(projectRoot: string, dir?: string): Promise<HarnessProblem[]> {
  const store = new HarnessStore(projectRoot, dir);
  const problems: HarnessProblem[] = [];
  const check = async <T>(file: string, repair: HarnessRepair, read: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await read();
    } catch (err) {
      problems.push({ file, message: problemMessage(err), repair });
      return undefined;
    }
  };

  const [config, cursor, plan] = await Promise.all([
    check(HARNESS_FILES.config, "restore", () => store.readConfig()),
    check(HARNESS_FILES.cursor, "restore", () => store.readCursor()),
    check(HARNESS_FILES.plan, "restore", () => store.readPlan()),
  ]);
  const replanPhase = cursor !== undefined && REPLAN_PHASES.includes(cursor.phase);
  await Promise.all([
    checkIfPresent(store, HARNESS_FILES.answerKey, check, "restore", () => store.readAnswerKey()),
    checkIfPresent(store, HARNESS_FILES.replan, check, replanPhase ? "restore" : "remove", () => store.readReplan()),
    check(HARNESS_FILES.chat, "remove", () => store.readChat()),
    check(HARNESS_FILES.marginNotes, "remove", () => store.readMarginNotes()),
    check(HARNESS_FILES.fileSummaries, "remove", () => store.readFileSummaries()),
    check(HARNESS_FILES.resume, "remove", () => store.tryReadResumeJournal()),
    check(HARNESS_FILES.queuedFixes, "remove", () => store.readQueuedFixes()),
    check(HARNESS_FILES.bigRequests, "remove", () => store.readBigRequests()),
    check(HARNESS_FILES.skills, "remove", () => store.readActiveSkills()),
    check(HARNESS_FILES.design, "remove", () => store.readDesign()),
    check(HARNESS_FILES.designDrafts, "remove", () => store.readDesignDrafts()),
    checkLog(store, problems),
  ]);
  const reviewNeeded = cursor?.phase === "RECONCILE" ? cursor.chunkId : null;
  for (const id of await chunkIds(store)) {
    await Promise.all([
      check(chunkPath(id, "chunk.json"), "restore", () => store.tryReadChunk(id)),
      check(chunkPath(id, "review.json"), id === reviewNeeded ? "back-to-decision" : "remove", () =>
        store.tryReadReview(id),
      ),
      check(chunkPath(id, "quiz.json"), "remove", () => store.tryReadQuiz(id)),
      check(chunkPath(id, "manual-tests.json"), "remove", () => store.tryReadManualTests(id)),
      check(chunkPath(id, "prefetch.json"), "remove", () => store.tryReadPrefetch(id)),
    ]);
  }
  if (config !== undefined && cursor !== undefined && plan !== undefined) {
    problems.push(...(await checkCursor(store, cursor, plan, problems)));
  }
  // The checks run in parallel; list the problems in a fixed order, top-level files first.
  return problems.sort((a, b) => fileRank(a.file) - fileRank(b.file) || a.file.localeCompare(b.file));
}

/** The order of the state folder's files in a list of problems: the session's core files first, chunks' files last. */
const FILE_ORDER: readonly string[] = [
  HARNESS_FILES.config,
  HARNESS_FILES.cursor,
  HARNESS_FILES.plan,
  HARNESS_FILES.answerKey,
  HARNESS_FILES.replan,
  HARNESS_FILES.chat,
  HARNESS_FILES.marginNotes,
  HARNESS_FILES.fileSummaries,
  HARNESS_FILES.resume,
  HARNESS_FILES.queuedFixes,
  HARNESS_FILES.bigRequests,
  HARNESS_FILES.skills,
  HARNESS_FILES.design,
  HARNESS_FILES.designDrafts,
  HARNESS_FILES.log,
];

function fileRank(file: string): number {
  const rank = FILE_ORDER.indexOf(file);
  return rank === -1 ? FILE_ORDER.length : rank;
}

/** Whether a problem can be fixed in place, without restoring LarkCode's state or setting the project up again. */
export function isRepairable(problem: HarnessProblem): boolean {
  return problem.repair !== "restore";
}

type Check = <T>(file: string, repair: HarnessRepair, read: () => Promise<T>) => Promise<T | undefined>;

/** Checks `file` only when it exists: files such as `answer-key.json` are written partway through a task. */
async function checkIfPresent<T>(
  store: HarnessStore,
  file: string,
  check: Check,
  repair: HarnessRepair,
  read: () => Promise<T>,
): Promise<void> {
  if (await store.has(file)) await check(file, repair, read);
}

/** Adds a problem for `log.jsonl` when any of its lines is bad, other than a last line cut short by a crash. */
async function checkLog(store: HarnessStore, problems: HarnessProblem[]): Promise<void> {
  let text: string;
  try {
    text = await store.readText(HARNESS_FILES.log);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return;
    problems.push({ file: HARNESS_FILES.log, message: problemMessage(err), repair: "drop-bad-lines" });
    return;
  }
  const bad = parseLogLines(text).filter((line) => !line.ok && !line.isCutShort);
  const first = bad[0];
  if (!first || first.ok) return;
  const more = bad.length > 1 ? t` (and ${bad.length - 1} more bad line${bad.length > 2 ? "s" : ""})` : "";
  problems.push({
    file: HARNESS_FILES.log,
    message: t`line ${first.number} is invalid${more}: ${first.error}`,
    repair: "drop-bad-lines",
  });
}

/** The problems with where the cursor points, given files that are each valid on their own. */
async function checkCursor(
  store: HarnessStore,
  cursor: Cursor,
  plan: Plan,
  found: readonly HarnessProblem[],
): Promise<HarnessProblem[]> {
  const cursorFile = HARNESS_FILES.cursor;
  if (cursor.chunkId === null) return [];
  if (!plan.chunks.some((chunk) => chunk.id === cursor.chunkId)) {
    return [
      { file: cursorFile, message: t`points at chunk ${cursor.chunkId}, which isn't in plan.json`, repair: "restore" },
    ];
  }
  const id = cursor.chunkId;
  const isReported = (file: string) => found.some((problem) => problem.file === file);
  const problems: HarnessProblem[] = [];
  const chunkFile = chunkPath(id, "chunk.json");
  if (PRESENTED_PHASES.includes(cursor.phase) && !isReported(chunkFile) && !(await store.has(chunkFile))) {
    problems.push({ file: chunkFile, message: t`is missing, but chunk ${id} is presented`, repair: "restore" });
  }
  const reviewFile = chunkPath(id, "review.json");
  if (cursor.phase === "RECONCILE" && !isReported(reviewFile) && !(await store.has(reviewFile))) {
    problems.push({
      file: reviewFile,
      message: t`is missing: LarkCode stopped while it reviewed your edits`,
      repair: "back-to-decision",
    });
  }
  if (REPLAN_PHASES.includes(cursor.phase) && !isReported(HARNESS_FILES.replan)) {
    if (!(await store.has(HARNESS_FILES.replan))) {
      problems.push({ file: HARNESS_FILES.replan, message: t`is missing during a re-plan`, repair: "restore" });
    }
  }
  return problems;
}

/** The chunk folders in `chunks/`, by id. Folders that aren't chunk ids are ignored. */
async function chunkIds(store: HarnessStore): Promise<ChunkId[]> {
  try {
    const entries = await readdir(store.path("chunks"), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && ChunkIdSchema.safeParse(entry.name).success)
      .map((entry) => entry.name)
      .sort();
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return [];
    throw err;
  }
}

/** A chunk's file relative to LarkCode's state, in POSIX form like the rest of the state folder's paths. */
export function chunkPath(id: ChunkId, file: string): string {
  return `chunks/${id}/${file}`;
}

/** The problem with a file as one line or a short list, without repeating the file's name. */
function problemMessage(err: unknown): string {
  if (err instanceof HarnessValidationError) return err.details.trim();
  return errorMessage(err);
}
