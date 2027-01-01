import { basename, resolve } from "node:path";
import {
  bigRequests,
  checkHarness,
  checkpointLabel,
  currentChunk,
  findRestorePoint,
  GitHelper,
  HARNESS_FILES,
  HarnessStore,
  hasErrorCode,
  isRepairable,
  keptChunksAfter,
  pendingItems,
  readCurrentManualTests,
  readCurrentQuiz,
  type WaitingBigRequest,
  waitingFixes,
} from "@larkcode/core";
import type {
  BigRequestView,
  ChunkFile,
  HarnessView,
  ManualTestsView,
  PresentedChunkView,
  QuizQuestionPrompt,
  QuizRoundView,
  QuizView,
  RecoveryView,
  SessionView,
} from "@larkcode/rpc";
import {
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

/**
 * Reads everything a client shows for the project at `projectRoot` from LarkCode's state and git. Changes nothing. When
 * LarkCode's state is broken, the view has `recovery` instead of `harness`, so the project still opens.
 */
export async function readSessionView(projectRoot: string): Promise<SessionView> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const projectName = basename(root) || root;
  if (!(await store.exists())) return { projectRoot: root, projectName, harness: null };
  try {
    return { projectRoot: root, projectName, harness: await readHarnessView(store) };
  } catch (err) {
    const recovery = await readRecoveryView(root);
    if (!recovery) throw err;
    return { projectRoot: root, projectName, harness: null, recovery };
  }
}

/** What is wrong with LarkCode's state, or undefined when every file checks out (so the failure lies elsewhere). */
async function readRecoveryView(root: string): Promise<RecoveryView | undefined> {
  const [first, ...rest] = await checkHarness(root);
  if (!first) return undefined;
  const problems = [first, ...rest];
  // Looking through checkpoints reads git, so only when a repair can't fix everything.
  const point = problems.every(isRepairable) ? undefined : await findRestorePoint(root);
  return { problems, restorePoint: point ? { label: checkpointLabel(point), date: point.date } : null };
}

async function readHarnessView(store: HarnessStore): Promise<HarnessView> {
  const [cursor, config, plan, request, spec, lld, chat, resume, waiting, big] = await Promise.all([
    store.readCursor(),
    store.readConfig(),
    store.readPlan(),
    readOptionalText(store, HARNESS_FILES.request),
    readOptionalText(store, HARNESS_FILES.spec),
    readOptionalText(store, HARNESS_FILES.lld),
    store.readChat(),
    // A broken journal only means nothing can be resumed; it must not stop the project opening.
    store.tryReadResumeJournal().catch(() => undefined),
    waitingFixes(store.projectRoot),
    bigRequests(store.projectRoot),
  ]);
  const isPresented = PRESENTED_PHASES.includes(cursor.phase);
  const chunkIndex = plan.chunks.findIndex((c) => c.id === cursor.chunkId);
  const [presented, review, replan, keptChunks] = await Promise.all([
    isPresented ? readPresented(store, plan, cursor) : null,
    cursor.phase === "RECONCILE" && cursor.chunkId ? store.readReview(cursor.chunkId) : null,
    REPLAN_PHASES.includes(cursor.phase) ? store.readReplan() : null,
    chunkIndex === -1 ? [] : keptChunksAfter(store, plan, chunkIndex),
  ]);
  return {
    phase: cursor.phase,
    mode: config.mode,
    chunkId: cursor.chunkId,
    request,
    spec,
    lld,
    plan,
    presented,
    quiz: presented ? toQuizView(config, await readCurrentQuiz(store, presented.chunk)) : null,
    manualTests: presented
      ? toManualTestsView(store, config, await readCurrentManualTests(store, presented.chunk))
      : null,
    review,
    pendingReviewItems: review ? pendingItems(review).map((pending) => pending.number) : [],
    keptChunks,
    waitingFixes: waiting.map(({ id, title, place, asksPlace, planned }) => ({
      id,
      title,
      place,
      asksPlace,
      isPlanned: planned !== null,
    })),
    bigRequests: big.map((request) => toBigRequestView(request, plan)),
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

function toBigRequestView(
  { id, title, request, attachments, suggested, state, addition, problem }: WaitingBigRequest,
  plan: Plan,
): BigRequestView {
  return {
    id,
    title,
    request,
    attachments: attachments.map(({ name }) => name),
    suggested,
    state,
    addition: addition && {
      hld: addition.hld,
      lld: addition.lld,
      chunks: addition.chunks.map(({ title, intent, files, estLines }) => ({ title, intent, files, estLines })),
      before: plan.chunks.find((chunk) => chunk.id === addition.before && chunk.status === "pending")?.title ?? null,
    },
    problem,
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

/** The quiz as the UI may show it: an open round's answers and reasons stay hidden until it is graded. */
export function toQuizView(config: Config, quiz: Quiz | undefined): QuizView {
  return {
    mode: config.quiz.mode,
    passThreshold: config.quiz.passThreshold,
    rounds: (quiz?.rounds ?? []).map(toRoundView),
  };
}

/** The presented chunk's manual tests with the project's setting. */
export function toManualTestsView(
  store: HarnessStore,
  config: Config,
  manualTests: ManualTests | undefined,
): ManualTestsView {
  return {
    mode: manualTestMode(config),
    note: manualTests?.note ?? null,
    prerequisites: manualTests?.prerequisites ?? [],
    tests: manualTests?.tests ?? [],
    isWritten: manualTests !== undefined,
    testData: (manualTests?.testData ?? []).map((file) => store.manualTestDataFile(file.path)),
  };
}

function toRoundView(round: QuizRound): QuizRoundView {
  const { reexplanation, questions, result } = round;
  if (result) return { graded: true, reexplanation, questions, result };
  return { graded: false, reexplanation, questions: questions.map(toQuestionPrompt) };
}

function toQuestionPrompt(question: QuizQuestion): QuizQuestionPrompt {
  const { correct: _correct, explanation: _explanation, choices, ...prompt } = question;
  return { ...prompt, choices: choices.map((choice) => choice.text) };
}

/** A text file of LarkCode's state, or null when it hasn't been written yet. */
async function readOptionalText(store: HarnessStore, file: string): Promise<string | null> {
  try {
    return await store.readText(file);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return null;
    throw err;
  }
}
