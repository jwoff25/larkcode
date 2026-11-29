import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@stepwise/providers/testing";
import type { QuizMode, QuizQuestion } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import { StepwiseError } from "./errors.js";
import { type QuizEvent, quizStatus, readCurrentQuiz, skipQuiz, startQuiz, submitQuiz } from "./quiz.js";
import { reexplainChunk } from "./reexplain.js";
import { reject } from "./reject.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk, SUM_V1 } from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { ...process.env };

const choiceQuestion: QuizQuestion = {
  kind: "multiple-choice",
  prompt: "What does sum(2, 3) return?",
  concept: "arrow functions",
  choices: ["5", "23"],
  correct: 0,
  explanation: "The arrow function returns a + b.",
};
const bugQuestion: QuizQuestion = {
  kind: "spot-the-bug",
  prompt: "Which line has the bug?",
  concept: "operators",
  file: "src/sum.mjs",
  code: "export const sum = (a, b) => a - b;\n",
  bugLines: [1],
  explanation: "It subtracts.",
};
const explainQuestion: QuizQuestion = {
  kind: "explain-line",
  prompt: "Explain line 1 in your own words.",
  concept: "exports",
  file: "src/sum.mjs",
  range: { startLine: 1, endLine: 1 },
  rubric: ["exports a function named sum", "it adds its two arguments"],
};

const firstRound = { reexplanation: null, questions: [choiceQuestion, bugQuestion, explainQuestion] };
const secondRound = {
  reexplanation: "Think of sum as a tiny machine: two numbers in, their total out.",
  questions: [{ ...choiceQuestion, prompt: "What does sum(1, 1) return?", choices: ["11", "2"], correct: 1 }],
};
const grade = (verdict: string) => ({ grades: [{ question: 3, verdict, feedback: "About the rubric." }] });

/** A project at chunk 001 presented, with quizzes in `mode`, and a scripted quizmaster. */
async function quizProject(mode: QuizMode, quizReplies: unknown[] = []) {
  const { root, store } = await deliveringProject(await tempDir(), undefined, mode);
  const quizmaster = scriptedProvider(quizReplies.map((r) => JSON.stringify(r)));
  const models = deliveryModels(EXPLANATIONS);
  const providerFor = (role: Parameters<typeof models.providerFor>[0]) =>
    role === "quizmaster" ? quizmaster.provider : models.providerFor(role);
  const presented = await presentChunk(root, { providerFor, env });
  return { root, store, quizmaster, explainer: models.explainer, providerFor, presented };
}

describe("gated quizzes", () => {
  it("waits at QUIZ after presenting a chunk, and refuses to approve it until the quiz is passed", async () => {
    const { root, store, presented } = await quizProject("gated");

    expect(presented.phase).toBe("QUIZ");
    expect(await store.readCursor()).toMatchObject({ phase: "QUIZ", chunkId: "001" });
    expect(await readFile(join(root, "src", "sum.mjs"), "utf8")).toBe(SUM_V1);
    await expect(approve(root)).rejects.toThrow(/Chunk 001 has a quiz to pass before you can approve it/);
    await expect(skipQuiz(root)).rejects.toThrow(StepwiseError);
    expect(await store.readCursor()).toMatchObject({ phase: "QUIZ" });
  });

  it("writes a round once, grades it, and after a failure re-explains what was missed with new questions", async () => {
    const replies = [firstRound, grade("incorrect"), secondRound];
    const { root, store, quizmaster, providerFor } = await quizProject("gated", replies);
    const events: QuizEvent[] = [];

    const started = await startQuiz(root, { providerFor, onProgress: (e) => events.push(e) });
    expect(started).toMatchObject({ chunkId: "001", roundNumber: 1, isNew: true, round: { result: null } });
    expect(events).toEqual([{ type: "quiz-writing", round: 1 }]);
    const roundInput = quizmaster.requests[0]?.messages[0]?.content;
    expect(roundInput).toContain("src/sum.mjs with the chunk applied:\n1 | export const sum");
    expect(roundInput).toContain("The explanation the user read:\nAdds code to src/sum.mjs.");
    expect(roundInput).toContain("The user hasn't edited the chunk.");
    expect(roundInput).toContain("Depth: teach.");
    // Asking again shows the same round without another model call.
    expect(await startQuiz(root, { providerFor })).toMatchObject({ roundNumber: 1, isNew: false });
    expect(quizmaster.requests).toHaveLength(1);

    await expect(submitQuiz(root, ["A"], { providerFor })).rejects.toThrow(/has 3 questions; give one answer for each/);
    await expect(submitQuiz(root, ["Z", "9", " "], { providerFor })).rejects.toThrow(
      "Answer 1 must be one of the choices, A to B. Answer 2 must be a line number from 1 to 1. Answer 3 is empty.",
    );
    const failed = await submitQuiz(root, ["b", "1", "It multiplies."], { providerFor });
    expect(failed.result).toEqual({
      answers: [
        { response: "B", verdict: "incorrect", feedback: "The answer is A. The arrow function returns a + b." },
        { response: "1", verdict: "correct", feedback: "It subtracts." },
        { response: "It multiplies.", verdict: "incorrect", feedback: "About the rubric." },
      ],
      score: 1 / 3,
      passThreshold: 0.8,
      passed: false,
    });
    // Only the free-text answer went to the quizmaster, with its rubric and the lines it is about.
    const gradingInput = quizmaster.requests[1]?.messages[0]?.content ?? "";
    expect(gradingInput).toContain("Question 3: Explain line 1 in your own words.");
    expect(gradingInput).toContain("The lines:\n1 | export const sum");
    expect(gradingInput).toContain("- it adds its two arguments");
    expect(gradingInput).not.toContain("Question 1");
    expect(await store.readCursor()).toMatchObject({ phase: "QUIZ" });
    expect((await store.readLog()).at(-1)).toMatchObject({
      type: "quiz",
      chunkId: "001",
      outcome: "failed",
      round: 1,
      score: 1 / 3,
    });

    const retry = await startQuiz(root, { providerFor });
    expect(retry).toMatchObject({ roundNumber: 2, isNew: true, round: { reexplanation: secondRound.reexplanation } });
    const retryInput = quizmaster.requests[2]?.messages[0]?.content ?? "";
    expect(retryInput).toContain("They missed:\n- arrow functions: What does sum(2, 3) return?\n- exports:");
    expect(retryInput).not.toContain("- operators:");
    expect(retryInput).toContain("Questions already asked (don't repeat them):\n- What does sum(2, 3) return?");
  });

  it("moves to the chunk's decision once the quiz is passed, so the chunk can be approved", async () => {
    const { root, store, providerFor } = await quizProject("gated", [firstRound, grade("partial")]);
    await startQuiz(root, { providerFor });

    const passed = await submitQuiz(root, ["A", "1", "It exports sum."], { providerFor });

    expect(passed.result).toMatchObject({ score: 2.5 / 3, passed: true });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect(quizStatus(await store.tryReadQuiz("001"))).toBe("passed");
    await expect(startQuiz(root, { providerFor })).rejects.toThrow(/Can't take a quiz now/);
    expect(await approve(root)).toMatchObject({ approved: "chunk", chunkId: "001" });
  });

  it("grades a round of code-graded questions without calling the quizmaster", async () => {
    const round = { reexplanation: null, questions: [choiceQuestion, bugQuestion] };
    const { root, quizmaster, providerFor } = await quizProject("gated", [round]);
    await startQuiz(root, { providerFor });

    expect((await submitQuiz(root, ["A", "1"], { providerFor })).result.passed).toBe(true);
    expect(quizmaster.requests).toHaveLength(1);
  });

  it("sends impossible or repeated questions back to the quizmaster", async () => {
    const outOfRange = { ...explainQuestion, range: { startLine: 1, endLine: 4 } };
    const notMutated = { ...bugQuestion, code: SUM_V1 };
    const badChoice = { ...choiceQuestion, correct: 2 };
    const replies = [
      { reexplanation: null, questions: [outOfRange, notMutated, badChoice] },
      firstRound,
      grade("incorrect"),
      { reexplanation: "Again.", questions: [choiceQuestion] },
      { reexplanation: null, questions: [{ ...choiceQuestion, prompt: "A new one?" }] },
      secondRound,
    ];
    const { root, quizmaster, providerFor } = await quizProject("gated", replies);

    await startQuiz(root, { providerFor });
    const problems = quizmaster.requests[1]?.messages.at(-1)?.content ?? "";
    expect(problems).toContain("src/sum.mjs has lines 1 to 1");
    expect(problems).toContain("the excerpt is the real code; put a bug in it");
    expect(problems).toContain("there are 2 choices, numbered from 0");

    await submitQuiz(root, ["B", "1", "no idea"], { providerFor });
    const retry = await startQuiz(root, { providerFor });
    expect(retry.roundNumber).toBe(2);
    const retryProblems = quizmaster.requests.slice(4).map((r) => r.messages.at(-1)?.content ?? "");
    expect(retryProblems[0]).toContain("this question was already asked");
    expect(retryProblems[1]).toContain("the last round was failed: explain the missed concepts again");
  });

  it("shows the quizmaster the user's edits to the chunk", async () => {
    const { root, quizmaster, providerFor } = await quizProject("gated", [firstRound]);
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");

    await startQuiz(root, { providerFor });

    expect(quizmaster.requests[0]?.messages[0]?.content).toMatch(
      /The user's edits to the chunk:\ndiff --git.*\+export const sum = \(a, b\) => b \+ a;/s,
    );
  });

  it("lets the user reject the chunk or go back from the quiz", async () => {
    const first = await quizProject("gated");
    expect(await reject(first.root)).toMatchObject({ rejected: "chunk", chunkId: "001" });
    expect(await first.store.readCursor()).toMatchObject({ phase: "ALTERNATIVE" });

    const second = await quizProject("gated");
    expect(await back(second.root)).toMatchObject({ undone: { chunkId: "001" }, reopened: undefined });
    expect(await second.store.readCursor()).toMatchObject({ phase: "PLAN_REVIEW" });
  });

  it("starts a fresh quiz when the chunk is presented again with other code", async () => {
    const { root, store, providerFor, presented } = await quizProject("gated", [firstRound]);
    await startQuiz(root, { providerFor });
    const other = { ...presented.chunk, appliedSha: "f".repeat(40) };

    expect(await readCurrentQuiz(store, presented.chunk)).toBeDefined();
    expect(await readCurrentQuiz(store, other)).toBeUndefined();
  });
  it("moves on from a quiz that was passed when a stopped run left the session at QUIZ", async () => {
    const { root, store, providerFor } = await quizProject("gated", [firstRound, grade("correct")]);
    await startQuiz(root, { providerFor });
    await submitQuiz(root, ["A", "1", "It exports sum, which adds."], { providerFor });
    // As if the run stopped after saving the graded round but before moving on.
    await store.writeCursor({ ...(await store.readCursor()), phase: "QUIZ" });

    await expect(startQuiz(root, { providerFor })).rejects.toThrow(
      /already passed the quiz on chunk 001: run "stepwise approve"/,
    );
    expect(await approve(root)).toMatchObject({ approved: "chunk", chunkId: "001" });
    expect((await store.readLog()).some((e) => e.type === "quiz" && e.outcome === "skipped")).toBe(false);
  });

  it("sends grades that miss or repeat a question back to the quizmaster", async () => {
    const twice = { grades: [...grade("correct").grades, ...grade("correct").grades] };
    const replies = [firstRound, { grades: [] }, twice, grade("correct")];
    const { root, quizmaster, providerFor } = await quizProject("gated", replies);
    await startQuiz(root, { providerFor });

    const graded = await submitQuiz(root, ["A", "1", "It exports sum."], { providerFor });

    expect(graded.result.passed).toBe(true);
    expect(quizmaster.requests).toHaveLength(4);
    expect(JSON.stringify(quizmaster.requests[2]?.messages)).toContain("grade each of questions 3 exactly once");
  });
});

describe("optional quizzes", () => {
  it("lets the user skip the quiz, logging the skip", async () => {
    const { root, store } = await quizProject("optional");

    await skipQuiz(root);

    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION" });
    expect((await store.readLog()).at(-2)).toMatchObject({ type: "quiz", chunkId: "001", outcome: "skipped" });
  });

  it("approves straight from the quiz, skipping it", async () => {
    const { root, store } = await quizProject("optional");

    expect(await approve(root)).toMatchObject({ approved: "chunk", chunkId: "001", nextChunk: { id: "002" } });
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
    expect((await store.readLog()).some((e) => e.type === "quiz" && e.outcome === "skipped")).toBe(true);
  });

  it("refuses quiz steps outside the quiz", async () => {
    const { root, providerFor } = await quizProject("off");
    await expect(startQuiz(root, { providerFor })).rejects.toThrow(
      /Can't take a quiz now: the session is at AWAIT_DECISION/,
    );
    await expect(submitQuiz(root, ["A"], { providerFor })).rejects.toThrow(StepwiseError);
    await expect(skipQuiz(root)).rejects.toThrow(StepwiseError);
  });
});

describe("reexplainChunk", () => {
  it("explains the chunk again, differently and aimed at what was unclear, keeping the code", async () => {
    const { root, store, presented, explainer, providerFor } = await quizProject("gated");
    const fresh = JSON.stringify({
      summary: "A second take: sum is a two-input adding machine.",
      annotations: [{ file: "src/sum.mjs", range: { startLine: 1, endLine: 1 }, kind: "line", text: "Another angle." }],
      whyNotes: [],
      next: { summary: "Then main.mjs uses it.", connectsVia: "the sum export" },
    });
    const again = scriptedProvider([fresh]);

    const chunk = await reexplainChunk(root, {
      providerFor: (role) => (role === "explainer" ? again.provider : providerFor(role)),
      focus: "  the arrow function ",
    });

    expect(chunk).toEqual({
      ...presented.chunk,
      summary: "A second take: sum is a two-input adding machine.",
      annotations: [{ file: "src/sum.mjs", range: { startLine: 1, endLine: 1 }, kind: "line", text: "Another angle." }],
      whyNotes: [],
      next: { title: "Chunk 002", summary: "Then main.mjs uses it.", connectsVia: "the sum export" },
    });
    expect(await store.readChunk("001")).toEqual(chunk);
    const input = again.requests[0]?.messages[0]?.content ?? "";
    expect(input).toContain("asked for the chunk to be explained again, differently:\nAdds code to src/sum.mjs.");
    expect(input).toContain("What the user found unclear: the arrow function");
    expect(explainer.requests).toHaveLength(1);
    expect(await store.readCursor()).toMatchObject({ phase: "QUIZ" });
  });

  it("refuses when no chunk is waiting", async () => {
    const { root, providerFor } = await quizProject("optional");
    await approve(root);
    await expect(reexplainChunk(root, { providerFor })).rejects.toThrow(/Can't explain the chunk again now/);
  });
});
