import { defaultConfig, type ManualTestMode, type QuizMode } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { LarkCodeError } from "./errors.js";
import {
  checkManualTests,
  type ManualTestsEvent,
  manualTestsStatus,
  readCurrentManualTests,
  skipManualTests,
  startManualTests,
} from "./manual-tests.js";
import { manualTestsDraftSchema } from "./manual-tests-prompt.js";
import { phaseAfterPresent, phaseAfterQuiz } from "./phases.js";
import { skipQuiz } from "./quiz.js";
import { reexplainChunk } from "./reexplain.js";
import { reject } from "./reject.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk } from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";
import { CHUNK_EDIT_PHASES } from "./write-guard.js";

const tempDir = useTempDirs();
const env = { ...process.env };

const twoTests = {
  note: "Start a Node REPL in the project folder first.",
  tests: [
    {
      title: "Adds two numbers",
      steps: ['Run: const { sum } = await import("./src/sum.mjs")', "Run: sum(2, 3)"],
      expected: "5",
    },
    { title: "Adds negatives", steps: ["Run: sum(-1, -2)"], expected: "-3" },
  ],
};

/** A project at chunk 001 presented with manual tests in `mode` (and quizzes in `quizMode`), and a scripted explainer. */
async function manualTestsProject(mode: ManualTestMode, replies: unknown[] = [twoTests], quizMode: QuizMode = "off") {
  const { root, store } = await deliveringProject(await tempDir(), undefined, quizMode);
  await store.writeConfig({ ...(await store.readConfig()), manualTests: { mode } });
  const models = deliveryModels([EXPLANATIONS[0] ?? "", ...replies.map((r) => JSON.stringify(r))]);
  const presented = await presentChunk(root, { providerFor: models.providerFor, env });
  return { root, store, explainer: models.explainer, providerFor: models.providerFor, presented };
}

describe("gated manual tests", () => {
  it("waits at VERIFY after presenting a chunk, and refuses to approve it before the tests are written", async () => {
    const { root, store, presented } = await manualTestsProject("gated");

    expect(presented.phase).toBe("VERIFY");
    expect(await store.readCursor()).toMatchObject({ phase: "VERIFY", chunkId: "001" });
    await expect(approve(root)).rejects.toThrow(/"Chunk 001" has manual tests to check off before you can approve it/);
    await expect(skipManualTests(root)).rejects.toThrow(LarkCodeError);
    await expect(checkManualTests(root, { numbers: [1], checked: true })).rejects.toThrow(/no manual tests yet/);
    expect(await store.readCursor()).toMatchObject({ phase: "VERIFY" });
  });

  it("has the explainer write the tests once, and approves the chunk once every one is checked off", async () => {
    const { root, store, explainer, providerFor } = await manualTestsProject("gated");
    const events: ManualTestsEvent[] = [];

    const started = await startManualTests(root, { providerFor, onProgress: (e) => events.push(e) });
    expect(started.isNew).toBe(true);
    expect(started.manualTests).toMatchObject({
      chunkId: "001",
      note: twoTests.note,
      tests: [
        { title: "Adds two numbers", checked: false },
        { title: "Adds negatives", checked: false },
      ],
    });
    expect(events).toEqual([{ type: "manual-tests-writing" }]);
    const input = explainer.requests[1]?.messages[0]?.content ?? "";
    expect(explainer.requests[1]?.system).toContain("Suggest manual tests for this chunk");
    expect(input).toContain("Approved spec:");
    expect(input).toContain(`The project's commands:\n- build: ${process.execPath} build.mjs`);
    expect(input).toContain("This is the first chunk.");
    expect(input).toContain("How the plan says to verify it:");
    expect(input).toContain("src/sum.mjs with the chunk applied:\n1 | export const sum");
    expect(input).toContain("Depth: teach.");
    // Asking again returns the same tests without another model call.
    expect(await startManualTests(root, { providerFor })).toMatchObject({ isNew: false });
    expect(explainer.requests).toHaveLength(2);

    await expect(checkManualTests(root, { numbers: [3], checked: true })).rejects.toThrow(
      "Give test numbers from 1 to 2 (not 3).",
    );
    await expect(checkManualTests(root, { numbers: [], checked: true })).rejects.toThrow(/from 1 to 2/);
    const one = await checkManualTests(root, { numbers: [1], checked: true });
    expect(manualTestsStatus(one)).toBe("checking");
    await expect(approve(root)).rejects.toThrow(/still to do: 2/);
    expect(await store.readCursor()).toMatchObject({ phase: "VERIFY" });

    // Un-checking puts a test back on the list; checking off the last one doesn't move the session.
    await checkManualTests(root, { numbers: [1], checked: false });
    const all = await checkManualTests(root, { numbers: [1, 2], checked: true });
    expect(manualTestsStatus(all)).toBe("done");
    expect(await store.readCursor()).toMatchObject({ phase: "VERIFY" });

    const approved = await approve(root);
    expect(approved).toMatchObject({ approved: "chunk", chunkId: "001" });
    const log = await store.readLog();
    expect(log).toContainEqual(
      expect.objectContaining({ type: "manual-tests", chunkId: "001", outcome: "passed", count: 2 }),
    );
    expect(log).toContainEqual(expect.objectContaining({ type: "transition", from: "VERIFY", to: "AWAIT_DECISION" }));
  });

  it("lets a chunk with nothing to try by hand be approved straight away", async () => {
    const nothing = { note: "This chunk only adds a helper nothing calls yet.", tests: [] };
    const { root, store, providerFor } = await manualTestsProject("gated", [nothing]);

    const { manualTests } = await startManualTests(root, { providerFor });
    expect(manualTestsStatus(manualTests)).toBe("done");
    await expect(checkManualTests(root, { numbers: [1], checked: true })).rejects.toThrow(/nothing to test by hand/);
    await approve(root);
    expect(await store.readLog()).toContainEqual(expect.objectContaining({ outcome: "passed", count: 0 }));
  });

  it("refuses approve at QUIZ, since gated manual tests come after the quiz", async () => {
    const { root, store, presented } = await manualTestsProject("gated", [twoTests], "optional");

    expect(presented.phase).toBe("QUIZ");
    await expect(approve(root)).rejects.toThrow(/manual tests to check off after its quiz/);
    // Nothing moved and no skip was logged.
    expect(await store.readCursor()).toMatchObject({ phase: "QUIZ" });
    expect((await store.readLog()).some((e) => e.type === "quiz")).toBe(false);

    await skipQuiz(root);
    expect(await store.readCursor()).toMatchObject({ phase: "VERIFY" });
  });

  it("lets the user re-explain, reject or go back at VERIFY, and edit the chunk there", async () => {
    const reexplained = EXPLANATIONS[0] ?? "";
    const { root, store, providerFor } = await manualTestsProject("gated", [twoTests, JSON.parse(reexplained)]);
    expect(CHUNK_EDIT_PHASES).toContain("VERIFY");

    await startManualTests(root, { providerFor });
    await reexplainChunk(root, { providerFor });
    expect(await store.readCursor()).toMatchObject({ phase: "VERIFY" });

    await reject(root, { reason: "test 2 failed" });
    expect(await store.readCursor()).toMatchObject({ phase: "ALTERNATIVE" });
    await back(root);
    expect(await store.readCursor()).toMatchObject({ phase: "PLAN_REVIEW" });
  });
});

describe("optional manual tests", () => {
  it("skips them on approve, logging the skip", async () => {
    const { root, store } = await manualTestsProject("optional");

    expect(await approve(root)).toMatchObject({ approved: "chunk", chunkId: "001" });
    expect(await store.readLog()).toContainEqual(
      expect.objectContaining({ type: "manual-tests", chunkId: "001", outcome: "skipped" }),
    );
  });

  it("skips them with skipManualTests, moving to the chunk's decision", async () => {
    const { root, store } = await manualTestsProject("optional");

    await skipManualTests(root);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION" });
    await expect(skipManualTests(root)).rejects.toThrow(/Can't skip manual tests now/);
  });

  it("starts afresh when the chunk is presented again with other code", async () => {
    const { root, store, providerFor } = await manualTestsProject("optional");
    const { manualTests } = await startManualTests(root, { providerFor });
    const chunk = await store.readChunk("001");

    expect(await readCurrentManualTests(store, chunk)).toEqual(manualTests);
    await store.writeManualTests({ ...manualTests, appliedSha: "0".repeat(40) });
    expect(await readCurrentManualTests(store, chunk)).toBeUndefined();
  });
});

describe("the gate order", () => {
  it("puts the quiz first, then the manual tests, then the decision", () => {
    const config = defaultConfig("custom");
    const on = { ...config, manualTests: { mode: "gated" as const } };
    const quizOff = { ...config, quiz: { ...config.quiz, mode: "off" as const } };

    expect(phaseAfterPresent(on)).toBe("QUIZ");
    expect(phaseAfterQuiz(on)).toBe("VERIFY");
    expect(phaseAfterPresent({ ...on, quiz: quizOff.quiz })).toBe("VERIFY");
    expect(phaseAfterPresent(quizOff)).toBe("AWAIT_DECISION");
    const { manualTests: _manualTests, ...legacy } = config;
    expect(phaseAfterQuiz(legacy)).toBe("AWAIT_DECISION");
  });
});

describe("the manual tests schema", () => {
  it("needs a note when there are no tests, and refuses two tests with the same title", () => {
    expect(manualTestsDraftSchema.safeParse({ note: null, tests: [] }).success).toBe(false);
    const test = { title: "Adds", steps: ["Run it"], expected: "5" };
    const repeated = manualTestsDraftSchema.safeParse({ note: null, tests: [test, { ...test, title: " adds " }] });
    expect(repeated.error?.issues[0]?.message).toBe("each test checks something different");
    expect(manualTestsDraftSchema.safeParse({ note: null, tests: [test] }).success).toBe(true);
  });
});
