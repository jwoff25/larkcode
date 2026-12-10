import { resolve } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import type {
  Chunk,
  Cursor,
  GradedAnswer,
  Quiz,
  QuizQuestion,
  QuizResult,
  QuizRound,
  Role,
  Verdict,
} from "@larkcode/schema";
import { chunkCheckpointLabel, currentChunk, PROJECT_PATHSPEC } from "./chunk-state.js";
import { explainedFiles } from "./chunk-writer.js";
import { LarkCodeError } from "./errors.js";
import { numberLines } from "./explain.js";
import { GitHelper } from "./git.js";
import { moveTo, phaseAfterQuiz, requirePhase, type SessionOptions } from "./phases.js";
import { gradeByCode, isCodeGraded, parseResponse, type RubricQuestion, scoreOf } from "./quiz-grading.js";
import { type MissedQuestion, quizGradingPrompt, quizRoundPrompt, type RubricAnswer } from "./quiz-prompt.js";
import { assertNotReadOnly } from "./read-only.js";
import { runRole } from "./roles.js";
import { HarnessStore } from "./store.js";

/** Progress while a quiz round is written or graded, for a client to show. */
export type QuizEvent = { type: "quiz-writing"; round: number } | { type: "quiz-grading" };

/** Options for the quiz steps that call the quizmaster. */
export interface QuizOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  onProgress?: (event: QuizEvent) => void;
}

/** Where a chunk's quiz stands. */
export type QuizStatus = "not-started" | "answering" | "failed" | "passed";

/** The status of `quiz` (undefined when none has been written for the presented chunk). */
export function quizStatus(quiz: Quiz | undefined): QuizStatus {
  const round = quiz?.rounds.at(-1);
  if (!round) return "not-started";
  if (round.result === null) return "answering";
  return round.result.passed ? "passed" : "failed";
}

/** The quiz on the chunk as it is presented now, or undefined when there is none (or only one on an earlier version). */
export async function readCurrentQuiz(store: HarnessStore, chunk: Chunk): Promise<Quiz | undefined> {
  const quiz = await store.tryReadQuiz(chunk.id);
  return quiz?.appliedSha === chunk.appliedSha ? quiz : undefined;
}

/** A round waiting for answers (or just graded), with its place in the quiz. */
export interface QuizRoundState {
  chunkId: string;
  round: QuizRound;
  /** 1-based. */
  roundNumber: number;
  /** True when this call wrote the round; false when it was already waiting for answers. */
  isNew: boolean;
}

/**
 * Starts the quiz on the presented chunk at QUIZ, or carries it on: returns the round waiting for answers if there
 * is one; otherwise the quizmaster writes a round (after a failed round: new questions on what was missed, with the
 * missed concepts explained again in another way). Questions see the chunk's code and explanation, and the user's
 * edits to it if they have made any.
 * @throws LarkCodeError at the wrong phase, when the quiz is already passed, or when the quizmaster fails.
 */
export async function startQuiz(projectRoot: string, options: QuizOptions): Promise<QuizRoundState> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "start a quiz");
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["QUIZ"], "take a quiz");
  const plan = await store.readPlan();
  const { planChunk } = currentChunk(plan, cursor);
  const [chunk, config] = await Promise.all([store.readChunk(planChunk.id), store.readConfig()]);
  const quiz = await readCurrentQuiz(store, chunk);
  const status = quizStatus(quiz);
  const last = quiz?.rounds.at(-1);
  if (status === "answering" && quiz && last) {
    return { chunkId: chunk.id, round: last, roundNumber: quiz.rounds.length, isNew: false };
  }
  if (status === "passed") {
    throw new LarkCodeError(`You already passed the quiz on chunk ${chunk.id}: run "larkcode approve" to approve it.`);
  }

  const git = new GitHelper(root, { signal: options.signal });
  const previous = quiz?.rounds ?? [];
  const roundNumber = previous.length + 1;
  options.onProgress?.({ type: "quiz-writing", round: roundNumber });
  const [files, edits] = await Promise.all([
    explainedFiles(git, chunk.baseSha, chunk.appliedSha),
    userEdits(git, chunk),
  ]);
  const previousPrompts = previous.flatMap((r) => r.questions.map((q) => q.prompt));
  const missed = last?.result ? missedQuestions(last) : [];
  const { value: draft } = await runRole(
    options.providerFor("quizmaster"),
    quizRoundPrompt({ files, previousPrompts, needsReexplanation: missed.length > 0 }),
    { depth: config.depth, planChunk, chunk, files, edits, previousPrompts, missed },
    { signal: options.signal },
  );
  const round: QuizRound = { reexplanation: draft.reexplanation, questions: draft.questions, result: null };
  await store.writeQuiz({ chunkId: chunk.id, appliedSha: chunk.appliedSha, rounds: [...previous, round] });
  return { chunkId: chunk.id, round, roundNumber, isNew: true };
}

/** The user's changes to the chunk since it was presented, as a diff, or undefined when there are none. */
async function userEdits(git: GitHelper, chunk: Chunk): Promise<string | undefined> {
  const snapshot = await git.checkpoint(
    `${chunkCheckpointLabel(chunk.id)}-quiz`,
    `LarkCode: quiz on chunk ${chunk.id}`,
  );
  const diff = await git.diff(chunk.appliedSha, snapshot.sha, PROJECT_PATHSPEC);
  return diff === "" ? undefined : diff;
}

/** The questions of a graded round that weren't answered correctly. */
function missedQuestions(round: QuizRound): MissedQuestion[] {
  return round.questions.flatMap((question, i) =>
    round.result?.answers[i]?.verdict === "correct" ? [] : [{ concept: question.concept, prompt: question.prompt }],
  );
}

/**
 * Grades the user's answers to the open round, one per question in order: multiple choice, predict the output and
 * spot the bug by code, the rest by the quizmaster against their rubrics. Passing (a score at or above the pass
 * threshold) moves the session on, to VERIFY when manual tests are on, else AWAIT_DECISION; after a failure `startQuiz` writes new questions.
 * @throws LarkCodeError at the wrong phase, with no open round, when an answer is missing or doesn't fit its question
 * (nothing is graded then), or when the quizmaster fails.
 */
export async function submitQuiz(
  projectRoot: string,
  responses: readonly string[],
  options: QuizOptions,
): Promise<QuizRoundState & { result: QuizResult }> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "grade a quiz");
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["QUIZ"], "answer a quiz");
  const { planChunk } = currentChunk(await store.readPlan(), cursor);
  const [chunk, config] = await Promise.all([store.readChunk(planChunk.id), store.readConfig()]);
  const quiz = await readCurrentQuiz(store, chunk);
  const open = quiz?.rounds.at(-1);
  if (!quiz || !open || open.result !== null) {
    throw new LarkCodeError(
      `There are no quiz questions waiting for answers on chunk ${chunk.id}. Start with "larkcode quiz".`,
    );
  }
  const parsed = parseResponses(open.questions, responses);

  options.onProgress?.({ type: "quiz-grading" });
  // Only explain-line answers need the chunk's files, to show the grader the lines.
  const files = open.questions.some((q) => q.kind === "explain-line")
    ? await explainedFiles(new GitHelper(root, { signal: options.signal }), chunk.baseSha, chunk.appliedSha)
    : [];
  const rubricGrades = await gradeRubricAnswers(open.questions, parsed, {
    options,
    contents: new Map(files.flatMap((f) => (f.content === undefined ? [] : [[f.path, f.content] as const]))),
  });
  const answers: GradedAnswer[] = open.questions.map((question, i) => {
    const response = parsed[i] ?? "";
    const grade = isCodeGraded(question) ? gradeByCode(question, response) : rubricGrades.get(i + 1);
    if (!grade) throw new Error(`submitQuiz: question ${i + 1} has no grade`);
    return { response, ...grade };
  });
  const score = scoreOf(answers.map((a) => a.verdict));
  const { passThreshold } = config.quiz;
  const result: QuizResult = { answers, score, passThreshold, passed: score >= passThreshold };
  const round: QuizRound = { ...open, result };
  const roundNumber = quiz.rounds.length;
  await store.writeQuiz({ ...quiz, rounds: [...quiz.rounds.slice(0, -1), round] });
  await store.appendLog({
    ts: now().toISOString(),
    type: "quiz",
    chunkId: chunk.id,
    outcome: result.passed ? "passed" : "failed",
    round: roundNumber,
    score,
  });
  if (result.passed) await moveTo(store, cursor, phaseAfterQuiz(config), { now });
  return { chunkId: chunk.id, round, roundNumber, isNew: false, result };
}

/** Every response checked against its question, in the stored form. @throws LarkCodeError listing what's wrong. */
function parseResponses(questions: readonly QuizQuestion[], responses: readonly string[]): string[] {
  if (responses.length !== questions.length) {
    throw new LarkCodeError(
      `The quiz has ${questions.length} question${questions.length === 1 ? "" : "s"}; give one answer for each (you gave ${responses.length}).`,
    );
  }
  const problems: string[] = [];
  const parsed = questions.map((question, i) => {
    const result = parseResponse(question, responses[i] ?? "");
    if (result.ok) return result.value;
    problems.push(`Answer ${i + 1} ${result.error}.`);
    return "";
  });
  if (problems.length > 0) throw new LarkCodeError(problems.join(" "));
  return parsed;
}

/** Grades the rubric questions' answers in one quizmaster call (none when there are no such questions). */
async function gradeRubricAnswers(
  questions: readonly QuizQuestion[],
  responses: readonly string[],
  context: { options: QuizOptions; contents: ReadonlyMap<string, string> },
): Promise<Map<number, { verdict: Verdict; feedback: string }>> {
  const toGrade: RubricAnswer[] = questions.flatMap((question, i) =>
    isCodeGraded(question)
      ? []
      : [{ number: i + 1, question, excerpt: excerptFor(question, context.contents), response: responses[i] ?? "" }],
  );
  if (toGrade.length === 0) return new Map();
  const numbers = toGrade.map((a) => a.number);
  const { value } = await runRole(context.options.providerFor("quizmaster"), quizGradingPrompt(numbers), toGrade, {
    signal: context.options.signal,
  });
  return new Map(value.grades.map((g) => [g.question, { verdict: g.verdict, feedback: g.feedback }]));
}

/** For explain-line: the lines asked about, numbered as the user saw them. */
function excerptFor(question: RubricQuestion, contents: ReadonlyMap<string, string>): string | undefined {
  if (question.kind !== "explain-line") return undefined;
  const content = contents.get(question.file);
  if (content === undefined) return undefined;
  const { startLine, endLine } = question.range;
  return numberLines(content)
    .split("\n")
    .slice(startLine - 1, endLine)
    .join("\n");
}

/**
 * Leaves QUIZ for the chunk's manual tests (when they are on) or its decision. When the presented chunk's quiz is already passed (a run stopped between
 * grading and moving on) it just moves on; otherwise it skips the quiz, logging the skip. Returns the new cursor.
 * @throws LarkCodeError when the quiz isn't passed and the project gates on quizzes.
 */
export async function leaveQuiz(store: HarnessStore, cursor: Cursor, options: { now: () => Date }): Promise<Cursor> {
  const [config, plan] = await Promise.all([store.readConfig(), store.readPlan()]);
  const { planChunk } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  if (quizStatus(await readCurrentQuiz(store, chunk)) === "passed") {
    return moveTo(store, cursor, phaseAfterQuiz(config), options);
  }
  if (config.quiz.mode === "gated") {
    throw new LarkCodeError(
      `Chunk ${planChunk.id} has a quiz to pass before you can approve it: run "larkcode quiz". ` +
        '(To make quizzes optional, set "quiz": { "mode": "optional" } in .harness/config.json.)',
    );
  }
  await store.appendLog({ ts: options.now().toISOString(), type: "quiz", chunkId: planChunk.id, outcome: "skipped" });
  return moveTo(store, cursor, phaseAfterQuiz(config), options);
}

/**
 * Skips the quiz on the presented chunk where quizzes are optional (or moves on from one already passed): the session
 * moves to VERIFY when manual tests are on, else AWAIT_DECISION.
 * @throws LarkCodeError at the wrong phase, or when the project gates on quizzes and the quiz isn't passed.
 */
export async function skipQuiz(projectRoot: string, options: SessionOptions = {}): Promise<void> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "skip the quiz");
  const store = new HarnessStore(resolve(projectRoot));
  const cursor = await store.readCursor();
  requirePhase(cursor, ["QUIZ"], "skip a quiz");
  await leaveQuiz(store, cursor, { now: options.now ?? (() => new Date()) });
}
