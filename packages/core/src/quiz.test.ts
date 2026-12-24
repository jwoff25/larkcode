import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { QuizMode, QuizQuestion } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { LarkCodeError } from "./errors.js";
import { type QuizEvent, quizStatus, readCurrentQuiz, skipQuiz, startQuiz, submitQuiz } from "./quiz.js";
import { reexplainChunk } from "./reexplain.js";
import { reject } from "./reject.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import { projectStateDir } from "./state-dir.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk, SUM_V1 } from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { ...process.env };

const choice = (text: string, why = `Why ${text}.`) => ({ text, why });
const choiceQuestion: QuizQuestion = {
  kind: "multiple-choice",
  prompt: "What does sum(2, 3) return?",
  concept: "arrow functions",
  code: null,
  choices: [choice("5"), choice("23", "Both are numbers, so + adds them.")],
  correct: 0,
  explanation: "The arrow function returns a + b.",
};
const bugQuestion: QuizQuestion = {
  kind: "multiple-choice",
  prompt: "Which line has the bug?",
  concept: "operators",
  code: "// sum\nexport const sum = (a, b) => a - b;\n",
  choices: [choice("Line 1"), choice("Line 2")],
  correct: 1,
  explanation: "It subtracts.",
};
const exportQuestion: QuizQuestion = {
  kind: "multiple-choice",
  prompt: "What does line 1 of src/sum.mjs export?",
  concept: "exports",
  code: null,
  choices: [choice("A function named sum"), choice("A default export"), choice("Nothing")],
  correct: 0,
  explanation: "export const sum makes a named export.",
};

const firstRound = { reexplanation: null, questions: [choiceQuestion, bugQuestion, exportQuestion] };
const secondRound = {
  reexplanation: "Think of sum as a tiny machine: two numbers in, their total out.",
  questions: [
    { ...choiceQuestion, prompt: "What does sum(1, 1) return?", choices: [choice("11"), choice("2")], correct: 1 },
  ],
};
/** Leaves the choices in the order the quizmaster wrote them. */
const noShuffle = () => 0.999_999;

/** A project at chunk 001 presented, with quizzes in `mode`, and a scripted quizmaster. */
async function quizProject(mode: QuizMode, quizReplies: unknown[] = []) {
  const { root, store } = await deliveringProject(await tempDir(), undefined, mode);
  const quizmaster = scriptedProvider(quizReplies.map((r) => JSON.stringify(r)));
  const models = deliveryModels(EXPLANATIONS);
  const providerFor = (role: Parameters<typeof models.providerFor>[0]) =>
    role === "quizmaster" ? quizmaster.provider : models.providerFor(role);
  const presented = await presentChunk(root, { providerFor, env });
  const quizOptions = { providerFor, random: noShuffle };
  return { root, store, quizmaster, explainer: models.explainer, providerFor, quizOptions, presented };
}

describe("gated quizzes", () => {
  it("waits at QUIZ after presenting a chunk, and refuses to approve it until the quiz is passed", async () => {
    const { root, store, presented } = await quizProject("gated");

    expect(presented.phase).toBe("QUIZ");
    expect(await store.readCursor()).toMatchObject({ phase: "QUIZ", chunkId: "001" });
    expect(await readFile(join(root, "src", "sum.mjs"), "utf8")).toBe(SUM_V1);
    await expect(approve(root)).rejects.toThrow(/Chunk 001 has a quiz to pass before you can approve it/);
    await expect(skipQuiz(root)).rejects.toThrow(LarkCodeError);
    expect(await store.readCursor()).toMatchObject({ phase: "QUIZ" });
  });

  it("writes a round once, grades it locally, and after a failure re-explains what was missed", async () => {
    const replies = [firstRound, secondRound];
    const { root, store, quizmaster, quizOptions } = await quizProject("gated", replies);
    const events: QuizEvent[] = [];

    const started = await startQuiz(root, { ...quizOptions, onProgress: (e) => events.push(e) });
    expect(started).toMatchObject({ chunkId: "001", roundNumber: 1, isNew: true, round: { result: null } });
    expect(events).toEqual([{ type: "quiz-writing", round: 1 }]);
    const roundInput = quizmaster.requests[0]?.messages[0]?.content;
    expect(roundInput).toContain("src/sum.mjs with the chunk applied:\n1 | export const sum");
    expect(roundInput).toContain("The explanation the user read:\nAdds code to src/sum.mjs.");
    expect(roundInput).toContain("The user hasn't edited the chunk.");
    expect(roundInput).toContain("Depth: teach.");
    // Asking again shows the same round without another model call.
    expect(await startQuiz(root, quizOptions)).toMatchObject({ roundNumber: 1, isNew: false });
    expect(quizmaster.requests).toHaveLength(1);

    await expect(submitQuiz(root, ["A"])).rejects.toThrow(/has 3 questions; give one answer for each/);
    await expect(submitQuiz(root, ["Z", "9", " "])).rejects.toThrow(
      "Answer 1 must be one of the choices, A to B. Answer 2 must be one of the choices, A to B. Answer 3 is empty.",
    );
    const failed = await submitQuiz(root, ["b", "2", "3"]);
    expect(failed.result).toEqual({
      answers: [
        {
          response: "B",
          verdict: "incorrect",
          feedback: "Both are numbers, so + adds them. The answer is A. The arrow function returns a + b.",
        },
        { response: "B", verdict: "correct", feedback: "It subtracts." },
        {
          response: "C",
          verdict: "incorrect",
          feedback: "Why Nothing. The answer is A. export const sum makes a named export.",
        },
      ],
      score: 1 / 3,
      passThreshold: 0.8,
      passed: false,
    });
    // Grading needed no model call.
    expect(quizmaster.requests).toHaveLength(1);
    expect(await store.readCursor()).toMatchObject({ phase: "QUIZ" });
    expect((await store.readLog()).at(-1)).toMatchObject({
      type: "quiz",
      chunkId: "001",
      outcome: "failed",
      round: 1,
      score: 1 / 3,
    });

    const retry = await startQuiz(root, quizOptions);
    expect(retry).toMatchObject({ roundNumber: 2, isNew: true, round: { reexplanation: secondRound.reexplanation } });
    const retryInput = quizmaster.requests[1]?.messages[0]?.content ?? "";
    expect(retryInput).toContain("They missed:\n- arrow functions: What does sum(2, 3) return?\n- exports:");
    expect(retryInput).not.toContain("- operators:");
    expect(retryInput).toContain("Questions already asked (don't repeat them):\n- What does sum(2, 3) return?");
  });

  it("moves to the chunk's decision once the quiz is passed, so the chunk can be approved", async () => {
    const { root, store, quizOptions } = await quizProject("gated", [firstRound]);
    await startQuiz(root, quizOptions);

    const passed = await submitQuiz(root, ["A", "B", "1"]);

    expect(passed.result).toMatchObject({ score: 1, passed: true });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect(quizStatus(await store.tryReadQuiz("001"))).toBe("passed");
    await expect(startQuiz(root, quizOptions)).rejects.toThrow(/Can't take a quiz now/);
    expect(await approve(root)).toMatchObject({ approved: "chunk", chunkId: "001" });
  });

  it("shuffles each question's choices and keeps the right answer with its choice", async () => {
    const { root, store, providerFor } = await quizProject("gated", [firstRound]);

    const started = await startQuiz(root, { providerFor, random: () => 0 });

    const [first] = started.round.questions;
    expect(first?.choices.map((c) => c.text)).toEqual(["23", "5"]);
    expect(first?.correct).toBe(1);
    expect((await store.tryReadQuiz("001"))?.rounds[0]?.questions[0]).toEqual(first);
    // Every question's right answer moved: B, A and C now.
    expect((await submitQuiz(root, ["B", "A", "C"])).result.passed).toBe(true);
  });

  it("sends impossible or repeated questions back to the quizmaster", async () => {
    const badChoice = { ...choiceQuestion, correct: 2 };
    const sameChoices = { ...exportQuestion, choices: [choice("Nothing"), choice(" nothing ")] };
    const replies = [
      { reexplanation: null, questions: [badChoice, sameChoices] },
      firstRound,
      { reexplanation: "Again.", questions: [choiceQuestion] },
      { reexplanation: null, questions: [{ ...choiceQuestion, prompt: "A new one?" }] },
      secondRound,
    ];
    const { root, quizmaster, quizOptions } = await quizProject("gated", replies);

    await startQuiz(root, quizOptions);
    const problems = quizmaster.requests[1]?.messages.at(-1)?.content ?? "";
    expect(problems).toContain("there are 2 choices, numbered from 0");
    expect(problems).toContain("every choice must be different");

    await submitQuiz(root, ["B", "1", "3"]);
    const retry = await startQuiz(root, quizOptions);
    expect(retry.roundNumber).toBe(2);
    const retryProblems = quizmaster.requests.slice(3).map((r) => r.messages.at(-1)?.content ?? "");
    expect(retryProblems[0]).toContain("this question was already asked");
    expect(retryProblems[1]).toContain("the last round was failed: explain the missed concepts again");
  });

  it("sets aside a quiz written before every question was multiple choice", async () => {
    const { root, store, quizmaster, presented, quizOptions } = await quizProject("gated", [firstRound]);
    const legacy = {
      chunkId: "001",
      appliedSha: presented.chunk.appliedSha,
      rounds: [
        {
          reexplanation: null,
          questions: [{ kind: "what-would-break", prompt: "Why?", concept: "x", rubric: ["y"] }],
          result: null,
        },
      ],
    };
    await writeFile(join(projectStateDir(root), "chunks", "001", "quiz.json"), JSON.stringify(legacy));

    expect(await store.tryReadQuiz("001")).toBeUndefined();
    const started = await startQuiz(root, quizOptions);
    expect(started).toMatchObject({ roundNumber: 1, isNew: true });
    expect(quizmaster.requests).toHaveLength(1);
  });

  it("shows the quizmaster the user's edits to the chunk", async () => {
    const { root, quizmaster, quizOptions } = await quizProject("gated", [firstRound]);
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");

    await startQuiz(root, quizOptions);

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
    const { root, store, quizOptions, presented } = await quizProject("gated", [firstRound]);
    await startQuiz(root, quizOptions);
    const other = { ...presented.chunk, appliedSha: "f".repeat(40) };

    expect(await readCurrentQuiz(store, presented.chunk)).toBeDefined();
    expect(await readCurrentQuiz(store, other)).toBeUndefined();
  });

  it("moves on from a quiz that was passed when a stopped run left the session at QUIZ", async () => {
    const { root, store, quizOptions } = await quizProject("gated", [firstRound]);
    await startQuiz(root, quizOptions);
    await submitQuiz(root, ["A", "B", "A"]);
    // As if the run stopped after saving the graded round but before moving on.
    await store.writeCursor({ ...(await store.readCursor()), phase: "QUIZ" });

    await expect(startQuiz(root, quizOptions)).rejects.toThrow(
      /already passed the quiz on chunk 001: run "larkcode approve"/,
    );
    expect(await approve(root)).toMatchObject({ approved: "chunk", chunkId: "001" });
    expect((await store.readLog()).some((e) => e.type === "quiz" && e.outcome === "skipped")).toBe(false);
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
    await expect(submitQuiz(root, ["A"])).rejects.toThrow(LarkCodeError);
    await expect(skipQuiz(root)).rejects.toThrow(LarkCodeError);
  });
});

describe("reexplainChunk", () => {
  it("explains the chunk again, differently and aimed at what was unclear, keeping the code", async () => {
    const { root, store, presented, explainer, providerFor } = await quizProject("gated");
    const fresh = JSON.stringify({
      summary: "A second take: sum is a two-input adding machine.",
      annotations: [{ file: "src/sum.mjs", range: { startLine: 1, endLine: 1 }, kind: "line", text: "Another angle." }],
      whyNotes: [],
      unitTests: [],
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
      unitTests: [],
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
