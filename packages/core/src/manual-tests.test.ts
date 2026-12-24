import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultConfig, type ManualTestMode, type QuizMode } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { MAX_CHUNK_GENERATE_ROUNDS } from "./chunk-generate.js";
import { LarkCodeError } from "./errors.js";
import {
  checkManualTests,
  type ManualTestsEvent,
  manualTestsStatus,
  readCurrentManualTests,
  skipManualTests,
  startManualTests,
} from "./manual-tests.js";
import { manualTestsDraftSchema, manualTestsDraftSchemaFor } from "./manual-tests-prompt.js";
import { phaseAfterPresent, phaseAfterQuiz } from "./phases.js";
import { skipQuiz } from "./quiz.js";
import { reexplainChunk } from "./reexplain.js";
import { reject } from "./reject.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import { projectStateDir } from "./state-dir.js";
import {
  ANSWER_KEY_FILES,
  deliveringProject,
  deliveryModels,
  EXPLANATIONS,
  filesReply,
  justInTimeProject,
  planned,
  presentChunk,
  SUM_V1,
} from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";
import { CHUNK_EDIT_PHASES } from "./write-guard.js";

const tempDir = useTempDirs();
const env = { ...process.env };

const PREREQUISITES = ["Open a terminal in the project folder"];

const twoTests = {
  note: "Both use the sum command this chunk adds.",
  prerequisites: PREREQUISITES,
  tests: [
    { title: "Adds two numbers", steps: ["Run: node sum.mjs 2 3"], expected: "5" },
    { title: "Adds negatives", steps: ["Run: node sum.mjs -1 -2"], expected: "-3" },
  ],
  testData: [],
};

const withData = {
  note: null,
  prerequisites: PREREQUISITES,
  tests: [
    {
      title: "Sums a file",
      steps: ["Run: node sum.mjs --file larkcode-test-data/numbers.txt."],
      expected: "6",
    },
  ],
  testData: [
    { path: "numbers.txt", content: "1\n2\n3\n" },
    { path: "more/empty.txt", content: "" },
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
      prerequisites: PREREQUISITES,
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
    expect(input).toContain("Files in the project with the chunk applied:\n");
    expect(input).toContain("- src/sum.mjs");
    expect(explainer.requests[1]?.system).toContain("Prerequisites come first");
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
    const nothing = {
      note: "This chunk only adds a helper nothing calls yet.",
      prerequisites: [],
      tests: [],
      testData: [],
    };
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

describe("test data for manual tests", () => {
  const dataDir = (root: string) => join(projectStateDir(root), "test-data");

  it("writes the test data before the tests and deletes it when the chunk leaves them", async () => {
    const { root, store, explainer, providerFor } = await manualTestsProject("gated", [withData]);

    const { manualTests } = await startManualTests(root, { providerFor });

    expect(manualTests.testData).toEqual(withData.testData);
    // The user sees where the file really is; on disk the step keeps the stand-in, so the state folder can move.
    expect(manualTests.tests[0]?.steps).toEqual([`Run: node sum.mjs --file ${join(dataDir(root), "numbers.txt")}.`]);
    expect(await store.readText("chunks/001/manual-tests.json")).toContain("--file larkcode-test-data/numbers.txt.");
    expect(await readFile(join(dataDir(root), "numbers.txt"), "utf8")).toBe("1\n2\n3\n");
    expect(await readFile(join(dataDir(root), "more", "empty.txt"), "utf8")).toBe("");
    const system = explainer.requests[1]?.system ?? "";
    expect(system).toContain("Never ask the user to run the unit or integration tests");
    expect(system).toContain("LarkCode writes them to larkcode-test-data/ before the user starts");
    expect(system).toContain("don't force tests");
    expect(system).toContain("let its timer run out");
    expect(system).toContain("No hacks");
    // Gone (a restored checkpoint, say): asking for the tests again puts the files back.
    await rm(dataDir(root), { recursive: true });
    await startManualTests(root, { providerFor });
    expect(await readFile(join(dataDir(root), "numbers.txt"), "utf8")).toBe("1\n2\n3\n");

    await checkManualTests(root, { numbers: [1], checked: true });
    await approve(root);
    expect(existsSync(dataDir(root))).toBe(false);
    expect(await store.readLog()).toContainEqual(expect.objectContaining({ outcome: "passed", count: 1 }));
  });

  it("deletes the test data when the tests are skipped or the chunk is rejected", async () => {
    const skipped = await manualTestsProject("optional", [withData]);
    await startManualTests(skipped.root, { providerFor: skipped.providerFor });
    await skipManualTests(skipped.root);
    expect(existsSync(dataDir(skipped.root))).toBe(false);

    const rejected = await manualTestsProject("gated", [withData]);
    await startManualTests(rejected.root, { providerFor: rejected.providerFor });
    await reject(rejected.root, { reason: "the sum is wrong" });
    expect(existsSync(dataDir(rejected.root))).toBe(false);
  });

  it("retries a draft that has the user run the test suite, telling the explainer why", async () => {
    const runsTests = {
      note: null,
      prerequisites: PREREQUISITES,
      tests: [{ title: "Tests pass", steps: ["Run: npm test"], expected: "All green" }],
      testData: [],
    };
    const { root, explainer, providerFor } = await manualTestsProject("optional", [runsTests, twoTests]);

    const { manualTests } = await startManualTests(root, { providerFor });

    expect(manualTests.tests.map((t) => t.title)).toEqual(["Adds two numbers", "Adds negatives"]);
    expect(JSON.stringify(explainer.requests[2]?.messages ?? [])).toContain("runs automated tests");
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
    expect(manualTestsDraftSchema.safeParse({ note: null, prerequisites: [], tests: [], testData: [] }).success).toBe(
      false,
    );
    const test = { title: "Adds", steps: ["Run it"], expected: "5" };
    const repeated = manualTestsDraftSchema.safeParse({
      note: null,
      prerequisites: PREREQUISITES,
      tests: [test, { ...test, title: " adds " }],
      testData: [],
    });
    expect(repeated.error?.issues[0]?.message).toBe("each test checks something different");
    expect(
      manualTestsDraftSchema.safeParse({ note: null, prerequisites: PREREQUISITES, tests: [test], testData: [] })
        .success,
    ).toBe(true);
  });

  it("refuses steps that run the automated tests or have the user write code, and keeps the user's own actions", () => {
    const schema = manualTestsDraftSchemaFor([], [], { test: ["make", "check"] });
    const draft = (step: string) => ({
      note: null,
      prerequisites: PREREQUISITES,
      tests: [{ title: "It works", steps: [step], expected: "ok" }],
      testData: [],
    });
    const message = (step: string) => schema.safeParse(draft(step)).error?.issues[0]?.message ?? "";

    for (const step of [
      "Run: pnpm test",
      "Run `npm run test -- sum`",
      "Run npx vitest run src/sum.test.ts",
      "Run pytest -k sum",
      "Run: go test ./...",
      "Run make check",
    ]) {
      expect(message(step), step).toContain("runs automated tests");
    }
    for (const step of [
      "Open a Node REPL",
      'Run: node -e "console.log(1)"',
      "Run python3 -c 'import app'",
      "Create a script called try.mjs",
      "Paste the following code into the console",
    ]) {
      expect(message(step), step).toContain("write or run code of their own");
    }
    for (const step of [
      "Open http://localhost:5173 and click Add",
      "Run: node cli.mjs import larkcode-test-data/users.csv",
      "Press Enter",
      "Run: pnpm dev",
    ]) {
      expect(schema.safeParse(draft(step)).success, step).toBe(true);
    }
  });

  it("refuses steps that go around the program through the browser console, dev tools or storage", () => {
    const draft = (step: string) => ({
      note: null,
      prerequisites: PREREQUISITES,
      tests: [{ title: "Result screen", steps: [step], expected: "The winner is shown" }],
      testData: [],
    });
    const message = (step: string) => manualTestsDraftSchema.safeParse(draft(step)).error?.issues[0]?.message ?? "";
    for (const step of [
      "Open the browser console and run endDebate()",
      "Open DevTools and go to the Application tab",
      "Run localStorage.setItem('timer', '1')",
      "Type window.store.finish() and press Enter",
      "In the JS console, call console.log(state)",
    ]) {
      expect(message(step), step).toContain("goes around the program");
    }
    for (const step of [
      "Click Start debate",
      "Wait for the 60-second timer to run out",
      "Check the result screen names a winner",
      "Open a terminal and run npm start",
    ]) {
      expect(manualTestsDraftSchema.safeParse(draft(step)).success, step).toBe(true);
    }
  });

  it("keeps test data inside the test data folder, one file per path", () => {
    const test = { title: "Imports", steps: ["Import the file"], expected: "3 rows" };
    const draft = (testData: unknown) => ({ note: null, prerequisites: PREREQUISITES, tests: [test], testData });
    for (const path of ["../escape.txt", "/etc/passwd", ".env", "a/../b", "a\\b", "dir/.hidden", ""]) {
      expect(manualTestsDraftSchema.safeParse(draft([{ path, content: "x" }])).success, path).toBe(false);
    }
    const clash = manualTestsDraftSchema.safeParse(
      draft([
        { path: "a", content: "" },
        { path: "a/b.txt", content: "" },
      ]),
    );
    expect(clash.error?.issues[0]?.message).toContain("a clashes with a/b.txt");
    expect(manualTestsDraftSchema.safeParse(draft([{ path: "in/users.csv", content: "id\n1\n" }])).success).toBe(true);
  });
});

describe("prerequisites", () => {
  const test = { title: "Adds", steps: ["Run: node sum.mjs 2 3"], expected: "5" };
  const draft = (prerequisites: string[], steps = test.steps) => ({
    note: null,
    prerequisites,
    tests: [{ ...test, steps }],
    testData: [],
  });
  const issues = (value: unknown, schema = manualTestsDraftSchema) =>
    schema.safeParse(value).error?.issues.map((issue) => ({ path: issue.path, message: issue.message })) ?? [];

  it("needs them when there are tests, and none when there are not", () => {
    expect(issues(draft([]))).toEqual([
      { path: ["prerequisites"], message: expect.stringContaining("get the program running") },
    ]);
    expect(
      issues({ note: "Nothing to try yet.", prerequisites: ["Run: npm run dev"], tests: [], testData: [] }),
    ).toEqual([{ path: ["prerequisites"], message: expect.stringContaining("prerequisites is []") }]);
    expect(issues(draft(["Open a terminal in the project folder"]))).toEqual([]);
  });

  it("lets them install, build, compile and start the program, but not run the tests or hacks", () => {
    for (const step of [
      "Run: pnpm install",
      "Run: npm run build",
      "Run: gcc main.c -o main",
      "Run: cargo build",
      "Run: dotnet build",
      "Run: pnpm dev and wait for Local: http://localhost:5173",
      "In a second terminal, run: node server.mjs",
      "Open http://localhost:5173 in your browser",
    ]) {
      expect(issues(draft(["Open a terminal in the project folder", step])), step).toEqual([]);
    }
    expect(issues(draft(["Run: pnpm test"]))[0]).toMatchObject({
      path: ["prerequisites", 0],
      message: expect.stringContaining("runs automated tests"),
    });
    expect(issues(draft(["Open DevTools"]))[0]?.message).toContain("goes around the program");
  });

  it("refuses a prerequisite that runs a missing entry point", () => {
    const server = { path: "src/server.ts", packageJson: "package.json", script: "dev", command: "tsx src/server.ts" };
    const schema = manualTestsDraftSchemaFor([server], ["package.json"]);
    expect(issues(draft(["Run: pnpm dev"]), schema)[0]).toMatchObject({
      path: ["prerequisites", 0],
      message: expect.stringContaining("src/server.ts isn't in the project yet"),
    });
  });

  it("refuses a test step that repeats a prerequisite", () => {
    const repeated = issues(draft(["Run: pnpm dev."], ["run:  pnpm dev", "Open http://localhost:5173"]));
    expect(repeated).toEqual([
      { path: ["tests", 0, "steps", 0], message: expect.stringContaining("already a prerequisite") },
    ]);
  });

  it("shows the explainer the project's run files", async () => {
    const packageJson = `${JSON.stringify({
      name: "sums",
      type: "module",
      dependencies: { "only-in-dependencies": "1" },
      scripts: { start: "node src/sum.mjs" },
    })}\n`;
    const { root, store } = await deliveringProject(await tempDir(), {
      answerKey: { ...ANSWER_KEY_FILES, "package.json": packageJson },
      plan: {
        chunks: [
          planned("001", ["src/sum.mjs", "package.json"], { intermediate: [{ path: "src/sum.mjs", content: SUM_V1 }] }),
          planned("002", ["src/main.mjs"], { dependsOn: ["001"] }),
          planned("003", ["src/sum.mjs", "test.mjs"], { dependsOn: ["002"] }),
        ],
      },
    });
    await store.writeConfig({ ...(await store.readConfig()), manualTests: { mode: "optional" } });
    const models = deliveryModels([EXPLANATIONS[0] ?? "", JSON.stringify(twoTests)]);
    await presentChunk(root, { providerFor: models.providerFor, env });

    const { manualTests } = await startManualTests(root, { providerFor: models.providerFor });

    expect(manualTests.prerequisites).toEqual(PREREQUISITES);
    const input = models.explainer.requests[1]?.messages[0]?.content ?? "";
    expect(input).toContain("How the project is built and run, from its own files:\npackage.json:\n{");
    expect(input).toContain('"start": "node src/sum.mjs"');
    // Only what says how to run it: not the dependencies.
    const runFiles = input.slice(input.indexOf("How the project is built"), input.indexOf("Files in the project"));
    expect(runFiles).toContain('"name": "sums"');
    expect(runFiles).not.toContain("only-in-dependencies");
  });
});

describe("manual tests before the entry point exists", () => {
  const server = { path: "src/server.ts", packageJson: "package.json", script: "dev", command: "tsx src/server.ts" };

  it("refuses a step that runs a missing entry point, by script or by file", () => {
    const schema = manualTestsDraftSchemaFor([server], ["package.json"]);
    const draft = (step: string) => ({
      note: null,
      prerequisites: PREREQUISITES,
      tests: [{ title: "Login", steps: [step], expected: "200" }],
      testData: [],
    });
    const result = schema.safeParse(draft("Run: pnpm dev"));
    expect(result.error?.issues[0]).toMatchObject({
      path: ["tests", 0, "steps", 0],
      message: expect.stringContaining("src/server.ts isn't in the project yet"),
    });
    expect(schema.safeParse(draft("Run: npx tsx src/server.ts")).success).toBe(false);
    expect(schema.safeParse(draft("Open http://localhost:3000/login")).success).toBe(true);
  });

  it("tells the explainer which chunk adds the entry point and retries a test that runs it anyway", async () => {
    const packageJson = `${JSON.stringify({ type: "module", scripts: { start: "node src/main.mjs" } })}\n`;
    const { root, store } = await deliveringProject(await tempDir(), {
      answerKey: { ...ANSWER_KEY_FILES, "package.json": packageJson },
      plan: {
        chunks: [
          planned("001", ["src/sum.mjs", "package.json"], { intermediate: [{ path: "src/sum.mjs", content: SUM_V1 }] }),
          planned("002", ["src/main.mjs"], { dependsOn: ["001"], title: "Total a list of numbers" }),
          planned("003", ["src/sum.mjs", "test.mjs"], { dependsOn: ["002"] }),
        ],
      },
    });
    await store.writeConfig({ ...(await store.readConfig()), manualTests: { mode: "optional" } });
    const runsMissing = {
      note: null,
      prerequisites: PREREQUISITES,
      tests: [{ title: "Starts", steps: ["Run: npm start"], expected: "No error" }],
      testData: [],
    };
    const models = deliveryModels([EXPLANATIONS[0] ?? "", JSON.stringify(runsMissing), JSON.stringify(twoTests)]);
    await presentChunk(root, { providerFor: models.providerFor, env });

    const { manualTests } = await startManualTests(root, { providerFor: models.providerFor });

    expect(manualTests.tests.map((t) => t.title)).toEqual(["Adds two numbers", "Adds negatives"]);
    const input = models.explainer.requests[1]?.messages[0]?.content ?? "";
    expect(input).toContain(
      'Not in the project yet, so the user can\'t run these:\n- src/main.mjs, which the "start" script in package.json (node src/main.mjs) needs; it arrives in "Total a list of numbers"',
    );
    expect(models.explainer.requests[1]?.system).toMatch(
      /Never ask the user to run a file or command that doesn't exist yet/,
    );
    const retry = JSON.stringify(models.explainer.requests[2]?.messages ?? []);
    expect(retry).toContain("src/main.mjs isn't in the project yet");
  });

  it("tells the explainer which new files nothing uses yet, so it doesn't send the user looking for them", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await store.writeConfig({ ...(await store.readConfig()), manualTests: { mode: "optional" } });
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "index.mjs"), "export const run = () => 0;\n");
    const unwiredSum = filesReply({ "src/sum.mjs": SUM_V1 });
    const models = deliveryModels(
      [EXPLANATIONS[0] ?? "", JSON.stringify(twoTests)],
      Array(MAX_CHUNK_GENERATE_ROUNDS).fill(unwiredSum),
    );
    await presentChunk(root, { providerFor: models.providerFor, env });

    await startManualTests(root, { providerFor: models.providerFor });

    const input = models.explainer.requests[1]?.messages[0]?.content ?? "";
    expect(input).toContain(
      "New in this chunk, but nothing in the project uses these yet, so the running program doesn't reach them:\n- src/sum.mjs",
    );
    expect(models.explainer.requests[1]?.system).toMatch(/Test only what the running program really reaches/);
  });
});
