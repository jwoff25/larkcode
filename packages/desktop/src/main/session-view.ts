import { basename, resolve } from "node:path";
import {
  currentChunk,
  GitHelper,
  HARNESS_FILES,
  HarnessStore,
  hasErrorCode,
  pendingItems,
  readCurrentManualTests,
  readCurrentQuiz,
} from "@larkcode/core";
import type {
  ChunkFile,
  HarnessView,
  ManualTestsView,
  PresentedChunkView,
  QuizQuestionPrompt,
  QuizRoundView,
  QuizView,
  SessionView,
} from "@larkcode/rpc";
import {
  assertNever,
  type Chunk,
  type Config,
  type Cursor,
  defaultLayoutPreset,
  type ManualTests,
  manualTestMode,
  type Phase,
  type Plan,
  projectSettings,
  type Quiz,
  type QuizQuestion,
  type QuizRound,
} from "@larkcode/schema";

/** Phases in which the current chunk is applied to the working tree and waiting for the user. */
const PRESENTED_PHASES: readonly Phase[] = ["QUIZ", "VERIFY", "AWAIT_DECISION", "RECONCILE"];
const REPLAN_PHASES: readonly Phase[] = ["REPLAN", "REPLAN_REVIEW"];

/** Reads everything a client shows for the project at `projectRoot` from `.harness/` and git. Changes nothing. */
export async function readSessionView(projectRoot: string): Promise<SessionView> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const projectName = basename(root) || root;
  if (!(await store.exists())) return { projectRoot: root, projectName, harness: null };
  return { projectRoot: root, projectName, harness: await readHarnessView(store) };
}

async function readHarnessView(store: HarnessStore): Promise<HarnessView> {
  const [cursor, config, plan, request, spec, chat, resume] = await Promise.all([
    store.readCursor(),
    store.readConfig(),
    store.readPlan(),
    readOptionalText(store, HARNESS_FILES.request),
    readOptionalText(store, HARNESS_FILES.spec),
    store.readChat(),
    // A broken journal only means nothing can be resumed; it must not stop the project opening.
    store.tryReadResumeJournal().catch(() => undefined),
  ]);
  const isPresented = PRESENTED_PHASES.includes(cursor.phase);
  const [presented, review, replan] = await Promise.all([
    isPresented ? readPresented(store, plan, cursor) : null,
    cursor.phase === "RECONCILE" && cursor.chunkId ? store.readReview(cursor.chunkId) : null,
    REPLAN_PHASES.includes(cursor.phase) ? store.readReplan() : null,
  ]);
  return {
    phase: cursor.phase,
    mode: config.mode,
    chunkId: cursor.chunkId,
    request,
    spec,
    plan,
    presented,
    quiz: presented ? toQuizView(config, await readCurrentQuiz(store, presented.chunk)) : null,
    manualTests: presented ? toManualTestsView(config, await readCurrentManualTests(store, presented.chunk)) : null,
    review,
    pendingReviewItems: review ? pendingItems(review).map((pending) => pending.number) : [],
    replan,
    layout: config.layout ?? { preset: defaultLayoutPreset(config.mode) },
    settings: projectSettings(config),
    chat: chat.turns,
    chatMode: chat.mode,
    resume: resume
      ? { trigger: resume.trigger, savedSteps: Object.keys(resume.entries).length, updatedAt: resume.updatedAt }
      : null,
  };
}

async function readPresented(store: HarnessStore, plan: Plan, cursor: Cursor): Promise<PresentedChunkView> {
  const { planChunk, index } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  return { chunk, position: index + 1, total: plan.chunks.length, files: await readChunkFiles(store, chunk) };
}

/** The files the chunk changes, as they read with the chunk applied (its `appliedSha`). */
async function readChunkFiles(store: HarnessStore, chunk: Chunk): Promise<ChunkFile[]> {
  const git = new GitHelper(store.projectRoot);
  return Promise.all(
    chunk.changes.map(async ({ file }) => ({ file, content: (await git.tryShowFile(chunk.appliedSha, file)) ?? null })),
  );
}

/** The quiz as the UI may show it: an open round's answers and rubrics stay hidden until it is graded. */
export function toQuizView(config: Config, quiz: Quiz | undefined): QuizView {
  return {
    mode: config.quiz.mode,
    passThreshold: config.quiz.passThreshold,
    rounds: (quiz?.rounds ?? []).map(toRoundView),
  };
}

/** The presented chunk's manual tests with the project's setting. */
export function toManualTestsView(config: Config, manualTests: ManualTests | undefined): ManualTestsView {
  return {
    mode: manualTestMode(config),
    note: manualTests?.note ?? null,
    tests: manualTests?.tests ?? [],
    isWritten: manualTests !== undefined,
  };
}

function toRoundView(round: QuizRound): QuizRoundView {
  const { reexplanation, questions, result } = round;
  if (result) return { graded: true, reexplanation, questions, result };
  return { graded: false, reexplanation, questions: questions.map(toQuestionPrompt) };
}

function toQuestionPrompt(question: QuizQuestion): QuizQuestionPrompt {
  switch (question.kind) {
    case "multiple-choice": {
      const { correct: _correct, explanation: _explanation, ...prompt } = question;
      return prompt;
    }
    case "predict-output": {
      const { answer: _answer, alsoAccept: _alsoAccept, explanation: _explanation, ...prompt } = question;
      return prompt;
    }
    case "spot-the-bug": {
      const { bugLines: _bugLines, explanation: _explanation, ...prompt } = question;
      return prompt;
    }
    case "explain-line":
    case "what-would-break": {
      const { rubric: _rubric, ...prompt } = question;
      return prompt;
    }
    default:
      return assertNever(question);
  }
}

/** A `.harness/` text file, or null when it hasn't been written yet. */
async function readOptionalText(store: HarnessStore, file: string): Promise<string | null> {
  try {
    return await store.readText(file);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return null;
    throw err;
  }
}
