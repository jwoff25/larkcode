import { randomUUID } from "node:crypto";
import { access, appendFile, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { t } from "@larkcode/i18n";
import {
  type ActiveSkills,
  ActiveSkillsSchema,
  type AnswerKey,
  AnswerKeySchema,
  type BigRequests,
  BigRequestsSchema,
  type Chat,
  ChatSchema,
  type Chunk,
  type ChunkId,
  ChunkSchema,
  type Config,
  ConfigSchema,
  type Cursor,
  CursorSchema,
  type DesignDrafts,
  DesignDraftsSchema,
  type DesignFile,
  DesignFileSchema,
  EMPTY_DESIGN_FILE,
  emptyChat,
  emptyMarginNotes,
  type FileSummaries,
  FileSummariesSchema,
  isLegacyQuiz,
  type LogEvent,
  LogEventSchema,
  MANUAL_TEST_DATA_DIR,
  MANUAL_TEST_DATA_STAND_IN,
  type ManualTestData,
  ManualTestDataSchema,
  type ManualTests,
  ManualTestsSchema,
  type MarginNotes,
  MarginNotesSchema,
  type Plan,
  PlanSchema,
  type Prefetch,
  PrefetchSchema,
  type ProjectRecord,
  ProjectRecordSchema,
  type QueuedFixes,
  QueuedFixesSchema,
  type Quiz,
  QuizSchema,
  type Replan,
  ReplanSchema,
  type ResumeJournal,
  ResumeJournalSchema,
  type Review,
  ReviewSchema,
  type ShownEnvValues,
  ShownEnvValuesSchema,
} from "@larkcode/schema";
import type { z } from "zod";
import { errorMessage, HarnessValidationError, hasErrorCode, LarkCodeError } from "./errors.js";
import { projectStateDir, realPathOfNearest } from "./state-dir.js";

/**
 * The name LarkCode's state goes by inside checkpoint commits, as if it were a folder of the project. On disk it lives
 * outside the project (see `projectStateDir`); older versions kept it at the project root under this name (see
 * `openProjectState`).
 */
export const HARNESS_DIR = ".harness";

/** The folder in a state folder that keeps the files the user sent in the chat, under their own names. */
export const CHAT_FILES_DIR = "assets";

/**
 * The folder in a state folder that keeps files older versions saved from the chat, named by a hash of their contents.
 */
export const ATTACHMENTS_DIR = "attachments";

/** How a chunk's manual tests name the test data folder on disk; the store fills in where it really is. */
const TEST_DATA_PATTERN = /(["']?)(?:\.\/)?(?:larkcode-test-data|\.harness\/test-data)\/([\w./-]*)(\1)/g;

/** The fixed files in a state folder, by role. */
export const HARNESS_FILES = {
  config: "config.json",
  spec: "spec.md",
  plan: "plan.json",
  /** The Low Level Design of a just-in-time plan, rendered from the chunker's outline. */
  lld: "lld.md",
  cursor: "cursor.json",
  conventions: "conventions.md",
  log: "log.jsonl",
  request: "request.md",
  answerKey: "answer-key.json",
  replan: "replan.json",
  chat: "chat.json",
  marginNotes: "margin-notes.json",
  /** What each file is for, kept from approved chunks (see `FileSummariesSchema`). */
  fileSummaries: "file-summaries.json",
  resume: "resume.json",
  /** The fixes waiting to join the plan (see `QueuedFixesSchema`). */
  queuedFixes: "queued-fixes.json",
  /** The big requests the user made while a plan was being delivered (see `BigRequestsSchema`). */
  bigRequests: "big-requests.json",
  /** The skills the planner chose for the current task (see `ActiveSkillsSchema`). */
  skills: "skills.json",
  /** The env-file values LarkCode wrote, which stay visible (see `ShownEnvValuesSchema` and env-files.ts). */
  envValues: "env-values.json",
  /** The task's design system and design references (see `DesignFileSchema`); the reference images sit in `design/`. */
  design: "design.json",
  /** The HLD and LLD as the models returned them (see `DesignDraftsSchema`). */
  designDrafts: "design-drafts.json",
  /** Which project the folder belongs to (see `ProjectRecordSchema`). */
  project: "project.json",
} as const;

/** The folder in the state folder that keeps the design references' images. */
export const DESIGN_DIR = "design";

/** The folder in the state folder that keeps the request, designs and plan of each finished task, one folder a task. */
export const PAST_TASKS_DIR = "past-tasks";

/**
 * Reads and writes the state folder of one project. Every JSON read and write goes through the
 * schema package, so a file on disk is never in a shape the rest of core doesn't expect.
 */
export class HarnessStore {
  /** The state folder, absolute. */
  readonly dir: string;

  /** `dir` overrides where the state is, such as a scratch copy being checked; unset, it is `projectStateDir`. */
  constructor(
    readonly projectRoot: string,
    dir: string = projectStateDir(projectRoot),
  ) {
    this.dir = dir;
  }

  /** Absolute path of a file in the state folder. */
  path(file: string): string {
    return join(this.dir, file);
  }

  /** Whether the project has a state folder. Throws if something that isn't a folder is in its place. */
  async exists(): Promise<boolean> {
    let isDirectory: boolean;
    try {
      isDirectory = (await stat(this.dir)).isDirectory();
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return false;
      throw err;
    }
    if (!isDirectory) {
      throw new LarkCodeError(t`${this.dir} exists but is not a folder. Move or rename it, then try again.`);
    }
    return true;
  }

  /** Whether the file `file` (relative to the state folder) exists. */
  async has(file: string): Promise<boolean> {
    try {
      await access(this.path(file));
      return true;
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return false;
      throw err;
    }
  }

  /** Reads and validates `project.json`, or returns undefined when there is none. */
  async tryReadProjectRecord(): Promise<ProjectRecord | undefined> {
    return (await this.has(HARNESS_FILES.project))
      ? this.readJson(HARNESS_FILES.project, ProjectRecordSchema)
      : undefined;
  }

  /** Records in `project.json` which project the folder belongs to, so a moved project can be found again. */
  writeProjectRecord(): Promise<void> {
    const root = realPathOfNearest(resolve(this.projectRoot));
    return this.writeJson(HARNESS_FILES.project, ProjectRecordSchema, { root });
  }

  /** Reads and validates `config.json`. */
  readConfig(): Promise<Config> {
    return this.readJson(HARNESS_FILES.config, ConfigSchema);
  }

  /** Validates and atomically writes `config.json`. */
  writeConfig(config: Config): Promise<void> {
    return this.writeJson(HARNESS_FILES.config, ConfigSchema, config);
  }

  /** Reads and validates `plan.json`. */
  readPlan(): Promise<Plan> {
    return this.readJson(HARNESS_FILES.plan, PlanSchema);
  }

  /** Validates and atomically writes `plan.json`. */
  writePlan(plan: Plan): Promise<void> {
    return this.writeJson(HARNESS_FILES.plan, PlanSchema, plan);
  }

  /** Reads and validates `cursor.json`. */
  readCursor(): Promise<Cursor> {
    return this.readJson(HARNESS_FILES.cursor, CursorSchema);
  }

  /** Validates and atomically writes `cursor.json`. */
  writeCursor(cursor: Cursor): Promise<void> {
    return this.writeJson(HARNESS_FILES.cursor, CursorSchema, cursor);
  }

  /** Reads and validates `answer-key.json`. */
  readAnswerKey(): Promise<AnswerKey> {
    return this.readJson(HARNESS_FILES.answerKey, AnswerKeySchema);
  }

  /** Validates and atomically writes `answer-key.json`. */
  writeAnswerKey(answerKey: AnswerKey): Promise<void> {
    return this.writeJson(HARNESS_FILES.answerKey, AnswerKeySchema, answerKey);
  }

  /** Reads and validates `replan.json`, the latest re-plan. */
  readReplan(): Promise<Replan> {
    return this.readJson(HARNESS_FILES.replan, ReplanSchema);
  }

  /** Validates and atomically writes `replan.json`. */
  writeReplan(replan: Replan): Promise<void> {
    return this.writeJson(HARNESS_FILES.replan, ReplanSchema, replan);
  }

  /** Reads and validates `chat.json`, or returns an empty chat when there is none yet. */
  async readChat(): Promise<Chat> {
    try {
      await access(this.path(HARNESS_FILES.chat));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return emptyChat();
      throw err;
    }
    return this.readJson(HARNESS_FILES.chat, ChatSchema);
  }

  /** Validates and atomically writes `chat.json`. */
  writeChat(chat: Chat): Promise<void> {
    return this.writeJson(HARNESS_FILES.chat, ChatSchema, chat);
  }

  /** Reads and validates `resume.json`, or returns undefined when no interrupted step left one. */
  async tryReadResumeJournal(): Promise<ResumeJournal | undefined> {
    try {
      await access(this.path(HARNESS_FILES.resume));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return undefined;
      throw err;
    }
    return this.readJson(HARNESS_FILES.resume, ResumeJournalSchema);
  }

  /** Validates and atomically writes `resume.json`. */
  writeResumeJournal(journal: ResumeJournal): Promise<void> {
    return this.writeJson(HARNESS_FILES.resume, ResumeJournalSchema, journal);
  }

  /** Removes `resume.json`, if there is one. */
  async removeResumeJournal(): Promise<void> {
    await rm(this.path(HARNESS_FILES.resume), { force: true });
  }

  /** Reads and validates `queued-fixes.json`, or returns no fixes when there is none yet. */
  async readQueuedFixes(): Promise<QueuedFixes> {
    if (!(await this.has(HARNESS_FILES.queuedFixes))) return { fixes: [] };
    return this.readJson(HARNESS_FILES.queuedFixes, QueuedFixesSchema);
  }

  /** Validates and atomically writes `queued-fixes.json`. Change it with `updateQueuedFixes`, which holds its lock. */
  writeQueuedFixes(queued: QueuedFixes): Promise<void> {
    return this.writeJson(HARNESS_FILES.queuedFixes, QueuedFixesSchema, queued);
  }

  /** Reads and validates `big-requests.json`, or returns no requests when there is none yet. */
  async readBigRequests(): Promise<BigRequests> {
    if (!(await this.has(HARNESS_FILES.bigRequests))) return { requests: [] };
    return this.readJson(HARNESS_FILES.bigRequests, BigRequestsSchema);
  }

  /** Validates and atomically writes `big-requests.json`. Change it with `updateBigRequests`, which holds its lock. */
  writeBigRequests(waiting: BigRequests): Promise<void> {
    return this.writeJson(HARNESS_FILES.bigRequests, BigRequestsSchema, waiting);
  }

  /** Reads and validates `margin-notes.json`, or returns no notes when there is none yet. */
  async readMarginNotes(): Promise<MarginNotes> {
    try {
      await access(this.path(HARNESS_FILES.marginNotes));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return emptyMarginNotes();
      throw err;
    }
    return this.readJson(HARNESS_FILES.marginNotes, MarginNotesSchema);
  }

  /** Validates and atomically writes `margin-notes.json`. */
  writeMarginNotes(notes: MarginNotes): Promise<void> {
    return this.writeJson(HARNESS_FILES.marginNotes, MarginNotesSchema, notes);
  }

  /** Reads and validates `file-summaries.json`, or returns none when no chunk has been approved with them yet. */
  async readFileSummaries(): Promise<FileSummaries> {
    try {
      await access(this.path(HARNESS_FILES.fileSummaries));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return { files: [] };
      throw err;
    }
    return this.readJson(HARNESS_FILES.fileSummaries, FileSummariesSchema);
  }

  /** Validates and atomically writes `file-summaries.json`. */
  writeFileSummaries(summaries: FileSummaries): Promise<void> {
    return this.writeJson(HARNESS_FILES.fileSummaries, FileSummariesSchema, summaries);
  }

  /** Reads and validates `env-values.json`, or returns none when LarkCode hasn't written an env file yet. */
  async readShownEnvValues(): Promise<ShownEnvValues> {
    try {
      await access(this.path(HARNESS_FILES.envValues));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return { files: {} };
      throw err;
    }
    return this.readJson(HARNESS_FILES.envValues, ShownEnvValuesSchema);
  }

  /** Validates and atomically writes `env-values.json`. */
  writeShownEnvValues(values: ShownEnvValues): Promise<void> {
    return this.writeJson(HARNESS_FILES.envValues, ShownEnvValuesSchema, values);
  }

  /** Reads and validates `skills.json`, or returns no skills when the task has none. */
  async readActiveSkills(): Promise<ActiveSkills> {
    if (!(await this.has(HARNESS_FILES.skills))) return { active: [] };
    return this.readJson(HARNESS_FILES.skills, ActiveSkillsSchema);
  }

  /** Validates and atomically writes `skills.json`. */
  writeActiveSkills(skills: ActiveSkills): Promise<void> {
    return this.writeJson(HARNESS_FILES.skills, ActiveSkillsSchema, skills);
  }

  /** Reads and validates `design.json`, or returns no design system and no references when there is none. */
  async readDesign(): Promise<DesignFile> {
    if (!(await this.has(HARNESS_FILES.design))) return EMPTY_DESIGN_FILE;
    return this.readJson(HARNESS_FILES.design, DesignFileSchema);
  }

  /** Validates and atomically writes `design.json`. */
  writeDesign(design: DesignFile): Promise<void> {
    return this.writeJson(HARNESS_FILES.design, DesignFileSchema, design);
  }

  /** Reads and validates `design-drafts.json`; empty when neither document was kept. */
  async readDesignDrafts(): Promise<DesignDrafts> {
    if (!(await this.has(HARNESS_FILES.designDrafts))) return {};
    return this.readJson(HARNESS_FILES.designDrafts, DesignDraftsSchema);
  }

  /** Validates and atomically writes `design-drafts.json`. */
  writeDesignDrafts(drafts: DesignDrafts): Promise<void> {
    return this.writeJson(HARNESS_FILES.designDrafts, DesignDraftsSchema, drafts);
  }

  /** Reads and validates `chunks/<id>/chunk.json`. */
  readChunk(id: ChunkId): Promise<Chunk> {
    return this.readJson(chunkFile(id), ChunkSchema);
  }

  /** Reads and validates `chunks/<id>/chunk.json`, or returns undefined when the chunk hasn't been written yet. */
  async tryReadChunk(id: ChunkId): Promise<Chunk | undefined> {
    return (await this.has(chunkFile(id))) ? this.readChunk(id) : undefined;
  }

  /** Validates and atomically writes `chunks/<id>/chunk.json`. */
  writeChunk(chunk: Chunk): Promise<void> {
    return this.writeJson(chunkFile(chunk.id), ChunkSchema, chunk);
  }

  /** Reads and validates `chunks/<id>/review.json`. */
  readReview(id: ChunkId): Promise<Review> {
    return this.readJson(reviewFile(id), ReviewSchema);
  }

  /** Reads and validates `chunks/<id>/review.json`, or returns undefined when the chunk has no review. */
  async tryReadReview(id: ChunkId): Promise<Review | undefined> {
    try {
      await access(this.path(reviewFile(id)));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return undefined;
      throw err;
    }
    return this.readReview(id);
  }

  /** Validates and atomically writes `chunks/<id>/review.json`. */
  writeReview(review: Review): Promise<void> {
    return this.writeJson(reviewFile(review.chunkId), ReviewSchema, review);
  }

  /**
   * Reads and validates `chunks/<id>/quiz.json`, or returns undefined when the chunk has no quiz yet or only one
   * written before every question was multiple choice (the chunk then gets a new quiz).
   */
  async tryReadQuiz(id: ChunkId): Promise<Quiz | undefined> {
    try {
      await access(this.path(quizFile(id)));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return undefined;
      throw err;
    }
    return this.readJson(quizFile(id), QuizSchema, { isStale: isLegacyQuiz });
  }

  /** Validates and atomically writes `chunks/<id>/quiz.json`. */
  writeQuiz(quiz: Quiz): Promise<void> {
    return this.writeJson(quizFile(quiz.chunkId), QuizSchema, quiz);
  }

  /** Reads and validates `chunks/<id>/prefetch.json`, or returns undefined when the chunk wasn't prefetched. */
  async tryReadPrefetch(id: ChunkId): Promise<Prefetch | undefined> {
    try {
      await access(this.path(prefetchFile(id)));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return undefined;
      throw err;
    }
    return this.readJson(prefetchFile(id), PrefetchSchema);
  }

  /** Validates and atomically writes `chunks/<id>/prefetch.json`. */
  writePrefetch(prefetch: Prefetch): Promise<void> {
    return this.writeJson(prefetchFile(prefetch.chunkId), PrefetchSchema, prefetch);
  }

  /** Deletes `chunks/<id>/prefetch.json`, if there is one: a prefetched chunk is used once at most. */
  async removePrefetch(id: ChunkId): Promise<void> {
    await rm(this.path(prefetchFile(id)), { force: true });
  }

  /** Reads and validates `chunks/<id>/manual-tests.json`, or returns undefined when the chunk has none yet. */
  async tryReadManualTests(id: ChunkId): Promise<ManualTests | undefined> {
    try {
      await access(this.path(manualTestsFile(id)));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return undefined;
      throw err;
    }
    const manualTests = await this.readJson(manualTestsFile(id), ManualTestsSchema);
    return mapSteps(manualTests, (text) => this.locateTestData(text));
  }

  /** The test data folder on disk, as text that a file's path can follow. */
  private testDataPrefix(): string {
    return `${this.path(MANUAL_TEST_DATA_DIR)}${sep}`;
  }

  /** Where the test data file at `path` is on disk while its manual tests are tried. */
  manualTestDataFile(path: string): string {
    return this.path(join(MANUAL_TEST_DATA_DIR, ...path.split("/")));
  }

  /**
   * `text` from a manual test with the test data folder's stand-in name (`manualTestDataPath`) replaced by where the
   * folder is, quoted when the path has a space so it can be pasted into a terminal.
   */
  private locateTestData(text: string): string {
    return text.replace(TEST_DATA_PATTERN, (_match, quote: string, path: string) => {
      // A full stop after the path ends the sentence, not the file's name.
      const file = path.replace(/\.+$/, "");
      const located = `${this.testDataPrefix()}${file}`;
      const mark = quote || (/\s/.test(located) ? '"' : "");
      return `${mark}${located}${mark}${quote ? "" : path.slice(file.length)}`;
    });
  }

  /** Validates and atomically writes `chunks/<id>/manual-tests.json`. */
  writeManualTests(manualTests: ManualTests): Promise<void> {
    // On disk the steps keep the stand-in name, so they still hold when the state folder moves.
    const portable = mapSteps(manualTests, (text) => text.replaceAll(this.testDataPrefix(), MANUAL_TEST_DATA_STAND_IN));
    return this.writeJson(manualTestsFile(manualTests.chunkId), ManualTestsSchema, portable);
  }

  /**
   * Replaces whatever is in `test-data/` with `files`: the test data for the manual tests being tried. The
   * schema keeps each path inside the folder.
   */
  async writeManualTestData(files: readonly ManualTestData[]): Promise<void> {
    await this.removeManualTestData();
    for (const file of files) {
      const { path } = ManualTestDataSchema.parse(file);
      await atomicWrite(this.manualTestDataFile(path), file.content);
    }
  }

  /** Deletes `test-data/`, if it is there: the manual tests it was for are done with. */
  async removeManualTestData(): Promise<void> {
    await rm(this.path(MANUAL_TEST_DATA_DIR), { recursive: true, force: true });
  }

  /** The Low Level Design (`lld.md`), or "" for a plan made before there was one, such as an answer-key plan. */
  async readLld(): Promise<string> {
    try {
      return await this.readText(HARNESS_FILES.lld);
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return "";
      throw err;
    }
  }

  /** Reads a text file such as `spec.md`. */
  readText(file: string): Promise<string> {
    return readFile(this.path(file), "utf8");
  }

  /** Atomically writes a text file such as `spec.md`. */
  writeText(file: string, text: string): Promise<void> {
    return atomicWrite(this.path(file), text);
  }

  /** Validates one event and appends it to `log.jsonl`. */
  async appendLog(event: LogEvent): Promise<void> {
    const parsed = LogEventSchema.safeParse(event);
    if (!parsed.success) throw new HarnessValidationError(HARNESS_FILES.log, formatIssues(parsed.error));
    await mkdir(this.dir, { recursive: true });
    await appendFile(this.path(HARNESS_FILES.log), `${JSON.stringify(parsed.data)}\n`, "utf8");
  }

  /**
   * Reads every event in `log.jsonl`, or none if the file doesn't exist yet. Throws on the first bad line, except a
   * last line with no newline that doesn't parse: an append cut short by a crash, which is skipped.
   */
  async readLog(): Promise<LogEvent[]> {
    let text: string;
    try {
      text = await this.readText(HARNESS_FILES.log);
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return [];
      throw err;
    }
    const events: LogEvent[] = [];
    for (const line of parseLogLines(text)) {
      if (line.isCutShort) continue;
      if (!line.ok) throw new HarnessValidationError(t`${HARNESS_FILES.log} line ${line.number}`, line.error);
      events.push(line.event);
    }
    return events;
  }

  private async readJson<S extends z.ZodType>(file: string, schema: S): Promise<z.output<S>>;
  private async readJson<S extends z.ZodType>(
    file: string,
    schema: S,
    options: { isStale: (raw: unknown) => boolean },
  ): Promise<z.output<S> | undefined>;
  private async readJson<S extends z.ZodType>(
    file: string,
    schema: S,
    options?: { isStale: (raw: unknown) => boolean },
  ): Promise<z.output<S> | undefined> {
    let raw: unknown;
    try {
      raw = JSON.parse(await this.readText(file));
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) throw new HarnessValidationError(file, t`file is missing`, { cause: err });
      if (err instanceof SyntaxError) throw new HarnessValidationError(file, err.message, { cause: err });
      throw err;
    }
    if (options?.isStale(raw)) return undefined;
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new HarnessValidationError(file, formatIssues(parsed.error));
    return parsed.data;
  }

  private async writeJson<S extends z.ZodType>(file: string, schema: S, value: z.input<S>): Promise<void> {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new HarnessValidationError(file, formatIssues(parsed.error));
    await atomicWrite(this.path(file), `${JSON.stringify(parsed.data, null, 2)}\n`);
  }
}

/** One non-blank line of `log.jsonl`: its event, or why it isn't one. */
export type LogLine = { number: number; text: string; isCutShort: boolean } & (
  | { ok: true; event: LogEvent }
  | { ok: false; error: string }
);

/**
 * Parses each non-blank line of `log.jsonl`. Lines are numbered as an editor would, counting blank ones, so an error
 * points at the right place. `isCutShort` marks a last line with no newline that doesn't parse: an interrupted append.
 */
export function parseLogLines(text: string): LogLine[] {
  const lines = text.split("\n");
  const lastIndex = lines.length - 1;
  return lines.flatMap((line, i): LogLine[] => {
    if (line.trim() === "") return [];
    const base = { number: i + 1, text: line };
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (err) {
      return [{ ...base, isCutShort: i === lastIndex, ok: false as const, error: errorMessage(err) }];
    }
    const parsed = LogEventSchema.safeParse(raw);
    if (!parsed.success) return [{ ...base, isCutShort: false, ok: false as const, error: formatIssues(parsed.error) }];
    return [{ ...base, isCutShort: false, ok: true as const, event: parsed.data }];
  });
}

/** `manualTests` with `change` applied to every text that can name a test data file. */
function mapSteps(manualTests: ManualTests, change: (text: string) => string): ManualTests {
  return {
    ...manualTests,
    ...(manualTests.prerequisites ? { prerequisites: manualTests.prerequisites.map(change) } : {}),
    tests: manualTests.tests.map((test) => ({
      ...test,
      steps: test.steps.map(change),
      expected: change(test.expected),
    })),
  };
}

/** The path of a chunk's record in the state folder. */
function chunkFile(id: ChunkId): string {
  return join("chunks", id, "chunk.json");
}

/** The path of a chunk's review of the user's edits in the state folder. */
function reviewFile(id: ChunkId): string {
  return join("chunks", id, "review.json");
}

/** The path of a chunk's quiz in the state folder. */
function quizFile(id: ChunkId): string {
  return join("chunks", id, "quiz.json");
}

/** The path of a chunk prefetched in the background in the state folder. */
function prefetchFile(id: ChunkId): string {
  return join("chunks", id, "prefetch.json");
}

/** The path of a chunk's manual tests in the state folder. */
function manualTestsFile(id: ChunkId): string {
  return join("chunks", id, "manual-tests.json");
}

/**
 * Write to a sibling temp file, flush it to disk, then rename, so neither a crash nor a power cut leaves a
 * half-written or empty file: readers see the old contents or the new ones.
 */
export async function atomicWrite(
  path: string,
  contents: string | Uint8Array,
  options: { mode?: number } = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    // `mode` applies when the file is created, so the temp file is never readable more widely than the result.
    const handle = await open(tmp, "w", options.mode);
    try {
      await handle.writeFile(contents, "utf8");
      // Without this, some file systems can commit the rename before the data, leaving an empty file after a crash.
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `  - ${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`).join("\n");
}
