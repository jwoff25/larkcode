import {
  type Checks,
  type Chunk,
  type Config,
  MAX_MANUAL_TEST_DATA_FILES,
  MAX_MANUAL_TEST_PREREQUISITES,
  MAX_MANUAL_TESTS,
  ManualTestDataSchema,
  ManualTestSchema,
  manualTestDataPath,
  type PlanChunk,
} from "@larkcode/schema";
import { z } from "zod";
import { describeEntryPoint, type EntryPoint, mentionsMissingEntryPoint } from "./entry-points.js";
import { type ExplainedFile, numberLines } from "./explain.js";
import type { RolePrompt } from "./roles.js";
import type { RunInfo } from "./run-info.js";
import { writingGuide } from "./writing-guide.js";

const ManualTestsDraftShapeSchema = z.strictObject({
  note: z.string().min(1).nullable(),
  prerequisites: z.array(z.string().min(1)).max(MAX_MANUAL_TEST_PREREQUISITES),
  tests: z.array(ManualTestSchema.omit({ checked: true })).max(MAX_MANUAL_TESTS),
  testData: z.array(ManualTestDataSchema).max(MAX_MANUAL_TEST_DATA_FILES),
});
/** Manual tests as the explainer suggests them, before any is checked off. */
export type ManualTestsDraft = z.infer<typeof ManualTestsDraftShapeSchema>;

/** A file the project's scripts run that isn't there yet, and the later chunk (by title) that adds it, if any. */
export interface NotRunnableYet {
  entry: EntryPoint;
  arrivesIn: string | undefined;
}

/**
 * Why `step` isn't something a user does by hand to try the program, or undefined when it is: it runs the project's
 * automated tests (the `test` command in `checks`, or a test runner), or makes the user write or run code of their
 * own (a REPL, `node -e`, a script to create).
 */
export function automatedStepProblem(step: string, checks: Checks | undefined): string | undefined {
  const text = step.toLowerCase();
  const testCommand = checks?.test?.join(" ").toLowerCase();
  if ((testCommand !== undefined && testCommand !== "" && text.includes(testCommand)) || TEST_RUNNER.test(text)) {
    return (
      "this step runs automated tests; LarkCode runs those itself. Manual tests are what a user does with the " +
      "program: click through the UI, run its command, send a request. If the chunk has nothing like that to try, " +
      "give no tests and say why in note."
    );
  }
  if (WRITE_CODE.test(text)) {
    return (
      "this step has the user write or run code of their own. Don't: drive the program the way a user would, and " +
      "put any input files it needs in testData so LarkCode prepares them. If the chunk can't be tried that way, " +
      "give no tests and say why in note."
    );
  }
  if (DEV_HACK.test(text)) {
    return (
      "this step goes around the program (the browser console or dev tools, its storage, its internals) instead of " +
      "using it. Test through what the user has: the UI, the program's own commands. Wait for a timer to run out or " +
      "play through to the screen you want to check. If a state can't be reached that way, leave that test out and " +
      "say why in note."
    );
  }
  return undefined;
}

/** Steps that reach into the program from outside instead of using it: the browser console, dev tools, storage. */
const DEV_HACK =
  /\b(browser|devtools|dev tools|javascript|js|developer) console\b|\bdev ?tools\b|\bdeveloper tools\b|\b(local|session)storage\b|\bwindow\.[a-z_$]|\bdocument\.[a-z_$]|\bconsole\.(log|dir|table)\(/;

/** Commands that run a test suite. */
const TEST_RUNNER =
  /\b(npm|pnpm|yarn|bun)( run)? test\b|\b(vitest|jest|mocha|pytest|phpunit|rspec|playwright test)\b|\b(go|cargo|dotnet|mvn|gradle|deno|swift|mix) test\b|\bunittest\b|\bctest\b/;

/** Steps that have the user write or run code: a REPL, an inline script, or a script file to create. */
const WRITE_CODE =
  /\brepl\b|\bnode (-e|-p|--eval|--print)\b|\bpython3? -c\b|\bruby -e\b|\b(create|write|save|make) (a |an |the |this )?(new |small |short |quick |test )?(script|test file|stub)\b|\bpaste (this|the following) (code|snippet)\b/;

/** A step as compared with the prerequisites: lower case, spaces collapsed, no trailing full stop. */
function normalStep(step: string): string {
  return step.trim().toLowerCase().replace(/\s+/g, " ").replace(/\.$/, "");
}

/**
 * The draft's schema: no tests needs a note saying why (and no prerequisites), tests need the prerequisites that get
 * the program running and don't repeat them in their steps, no two tests may check the same thing, no step or
 * prerequisite may run an entry point that isn't in the project yet (`missing`; `presentPaths` are the files that
 * are), run the automated tests or have the user write code (`checks` names the project's test command), and test
 * data files need paths of their own.
 */
export function manualTestsDraftSchemaFor(
  missing: readonly EntryPoint[],
  presentPaths: readonly string[],
  checks?: Checks,
): z.ZodType<ManualTestsDraft> {
  return ManualTestsDraftShapeSchema.superRefine((draft, ctx) => {
    const dataPaths = draft.testData.map((file) => file.path);
    dataPaths.forEach((path, i) => {
      const clash = dataPaths.find((other, j) => j !== i && (other === path || other.startsWith(`${path}/`)));
      if (clash !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["testData", i, "path"],
          message: `${path} clashes with ${clash}: give each file its own path`,
        });
      }
    });
    if (draft.tests.length === 0 && draft.note === null) {
      ctx.addIssue({
        code: "custom",
        path: ["note"],
        message: "with no tests, say why there is nothing to try by hand yet",
      });
    }
    if (draft.tests.length === 0 && draft.prerequisites.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["prerequisites"],
        message: "with no tests there is nothing to prepare: prerequisites is []",
      });
    }
    if (draft.tests.length > 0 && draft.prerequisites.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["prerequisites"],
        message:
          "list everything the user does before the first test to get the program running: install what it needs, " +
          "build or compile it, start its server, open it (the page's URL, the app, a terminal in the right folder)",
      });
    }
    const checkStep = (step: string, path: (string | number)[]) => {
      const automated = automatedStepProblem(step, checks);
      if (automated !== undefined) ctx.addIssue({ code: "custom", path, message: automated });
      const entry = mentionsMissingEntryPoint(step, missing, presentPaths);
      if (entry === undefined) return;
      ctx.addIssue({
        code: "custom",
        path,
        message:
          `${entry.path} isn't in the project yet, so this step can't run (${describeEntryPoint(entry)} needs it). ` +
          "Test the chunk another way, or give no tests and say in note when it can be run.",
      });
    };
    draft.prerequisites.forEach((step, i) => {
      checkStep(step, ["prerequisites", i]);
    });
    const prerequisites = new Set(draft.prerequisites.map(normalStep));
    const seen = new Set<string>();
    draft.tests.forEach((test, i) => {
      const title = test.title.trim().toLowerCase();
      if (seen.has(title)) {
        ctx.addIssue({ code: "custom", path: ["tests", i, "title"], message: "each test checks something different" });
      }
      seen.add(title);
      test.steps.forEach((step, j) => {
        if (prerequisites.has(normalStep(step))) {
          ctx.addIssue({
            code: "custom",
            path: ["tests", i, "steps", j],
            message: "this step is already a prerequisite, done once before the tests: leave it out of the test",
          });
        }
        checkStep(step, ["tests", i, "steps", j]);
      });
    });
  });
}

/** The draft's schema when every entry point exists. */
export const manualTestsDraftSchema: z.ZodType<ManualTestsDraft> = manualTestsDraftSchemaFor([], []);

/** Input to the explainer's manual tests prompt. */
export interface ManualTestsInput {
  spec: string;
  depth: Config["depth"];
  /** The project's own commands, when the spec named them. */
  checks: Checks | undefined;
  planChunk: PlanChunk;
  chunk: Chunk;
  /** The chunks before this one that are in the project now (approved or written by the user). */
  builtSoFar: readonly PlanChunk[];
  files: readonly ExplainedFile[];
  /** Files the project's scripts run that this chunk's result doesn't have yet. */
  notRunnableYet?: readonly NotRunnableYet[];
  /** Files the chunk adds that nothing in the project uses yet (see `unwiredFiles`): the running program can't reach them. */
  unwired?: readonly string[];
  /** How the project is built and run, for the prerequisites. */
  runInfo?: RunInfo;
}

/**
 * The explainer's prompt for the checks a user does by hand to see that a chunk works. `missing` and `presentPaths`
 * feed the schema's check that no step runs an entry point that isn't there yet, and `checks` its check that no step
 * runs the project's tests.
 */
export function manualTestsPromptFor(
  missing: readonly EntryPoint[],
  presentPaths: readonly string[],
  checks?: Checks,
): RolePrompt<ManualTestsInput, ManualTestsDraft> {
  return { ...manualTestsPrompt, schema: manualTestsDraftSchemaFor(missing, presentPaths, checks) };
}

/** The explainer's prompt for the checks a user does by hand to see that a chunk works. */
export const manualTestsPrompt: RolePrompt<ManualTestsInput, ManualTestsDraft> = {
  role: "explainer",
  name: "manual_tests",
  system:
    "You are the explainer in LarkCode, a coding harness that delivers code to a human in small chunks. The chunk " +
    "below is now in their files. Before they approve it, they check by hand that it works.\n\n" +
    "Suggest manual tests for this chunk: what a user does with the program itself to see the change working, " +
    "such as opening a page and clicking a button, filling in a form, running the program's own CLI command, or " +
    "sending a request to its server, and what they should see. Each test has a short title, concrete steps " +
    "(exact commands, inputs and things to click, one action per step) and the expected result. Test what this " +
    "chunk adds or changes, including an edge case or failure path where it has one, using only what the project " +
    "can do now: no features from later chunks. Prefer a few sharp tests over many.\n" +
    "Use the program the way its user would, even when that is slower: to check a debate's result screen, start " +
    "a debate, let its timer run out and look at the result, rather than forcing the state some other way. No " +
    "hacks: never ask the user to type into the browser console or dev tools, edit local storage or the files the " +
    "program keeps its data in, change the code or its constants (to shorten a timer, say), or call functions or " +
    "endpoints the user has no way to reach. When a state can't be reached through the program in a few minutes, " +
    "leave that test out and say why in note.\n" +
    "Manual tests are not automated tests. Never ask the user to run the unit or integration tests, the test " +
    "suite, the type checker or a build as a check: LarkCode runs those itself. Never ask them to write code, a " +
    "script or a stub, to open a REPL, or to run code with node -e or python -c.\n" +
    "Prerequisites come first: the steps the user does once, in order, before any test, so that every test can " +
    "start from a running program. Include everything it takes, with exact commands, because LarkCode checked the " +
    "code in a copy of the project and nothing is running in the user's own: open a terminal in the project folder " +
    "(name the subfolder when the program lives in one); install dependencies with the project's setup command " +
    "when the program needs them (always when this chunk adds a dependency); build or compile the program when it " +
    "has to be built to run (gcc, cargo build, dotnet build, npm run build); start each server or process the tests " +
    "use (the dev server, the API, a database) and say what shows it is ready, such as the URL it prints; then open " +
    "it (the page's URL in a browser, the app, the command's --help). Take the commands from the project's own " +
    "files below (package.json scripts, a Makefile, a README), never guess a script that isn't there. Say when a " +
    "step keeps running in its terminal and the next one needs a second terminal. One action per step. Tests then " +
    "start from that point and never repeat a prerequisite. A test that needs the program restarted or a different " +
    "start says so in its own steps. With no tests, prerequisites is [].\n" +
    `Test data: when a test needs input files (a CSV to import, a JSON config to load, a sample document), put ` +
    `each one in testData with its full content. LarkCode writes them to ${manualTestDataPath("")} before the ` +
    `user starts and deletes them afterwards, so the user never makes or cleans up test data. In steps, name each ` +
    `file by that path (a testData file at sample.csv is ${manualTestDataPath("sample.csv")}) and pass it to the ` +
    "program the way a user would: as an argument, in a file picker, or by pasting its text. Keep the files " +
    "small. testData is [] when the tests need none.\n" +
    "Not every chunk has something to try by hand. When it has nothing a user can see or do (a type, a helper, a " +
    "refactor, code nothing uses yet, or a program whose entry point isn't there yet), don't force tests: give " +
    "no tests and say in note why, and which chunk makes it something to try.\n" +
    "Never ask the user to run a file or command that doesn't exist yet. When the input lists entry points that " +
    "aren't in the project yet, don't start the program.\n" +
    "Test only what the running program really reaches. Go by the files, not by the plan: when the input lists " +
    "new files nothing uses yet, the user can't see them by running the program (a component no page renders, a " +
    "route no router mounts), so never ask them to look for that behaviour in the app; test what the program does " +
    "reach, or give no tests and say in note that nothing uses the new code yet.\n" +
    "note: anything else the user should know about the tests (not the setup, which goes in prerequisites), or " +
    "null; with no tests, why there is nothing to try by hand yet and when there will be.\n\n" +
    writingGuide("manual-tests"),
  schema: manualTestsDraftSchema,
  render: (input) => [{ role: "user", content: renderManualTestsInput(input) }],
};

function renderManualTestsInput(input: ManualTestsInput): string {
  const {
    spec,
    depth,
    checks,
    planChunk,
    chunk,
    builtSoFar,
    files,
    notRunnableYet = [],
    unwired = [],
    runInfo,
  } = input;
  const style =
    depth === "teach"
      ? "Depth: teach. The reader is learning: spell out every step and say what each result shows. 2 to 4 tests."
      : "Depth: brief. The reader is experienced: terse steps. 1 to 3 tests.";
  return [
    `Approved spec:\n${spec}`,
    style,
    checks === undefined
      ? "The project's commands aren't known."
      : `The project's commands:\n${commandLines(checks).join("\n")}`,
    ...(runInfo === undefined ? [] : renderRunInfo(runInfo)),
    builtSoFar.length === 0
      ? "This is the first chunk."
      : `Already in the project:\n${builtSoFar.map((c) => `- ${c.id}: ${c.title}`).join("\n")}`,
    `This chunk (${chunk.id}): ${planChunk.title}\nIntent: ${planChunk.intent}\nHow the plan says to verify it: ${planChunk.verify}`,
    `What the chunk does:\n${chunk.summary}`,
    ...(notRunnableYet.length === 0
      ? []
      : [
          `Not in the project yet, so the user can't run these:\n${notRunnableYet
            .map(
              ({ entry, arrivesIn }) =>
                `- ${entry.path}, which ${describeEntryPoint(entry)} needs; ` +
                (arrivesIn === undefined ? "no later chunk adds it" : `it arrives in "${arrivesIn}"`),
            )
            .join("\n")}`,
        ]),
    ...(unwired.length === 0
      ? []
      : [
          `New in this chunk, but nothing in the project uses these yet, so the running program doesn't reach them:\n${unwired
            .map((path) => `- ${path}`)
            .join("\n")}`,
        ]),
    ...files.map((file) =>
      file.content === undefined
        ? `The chunk deletes ${file.path}.`
        : `${file.path} with the chunk applied:\n${numberLines(file.content)}`,
    ),
  ].join("\n\n");
}

/** The project's run files and file list, for the prerequisites. */
function renderRunInfo(runInfo: RunInfo): string[] {
  const more = runInfo.morePaths > 0 ? `\n…and ${runInfo.morePaths} more` : "";
  return [
    runInfo.runFiles.length === 0
      ? "The project has no files that say how to build or run it (no package.json, Makefile, README and so on)."
      : `How the project is built and run, from its own files:\n${runInfo.runFiles
          .map((file) => `${file.path}:\n${file.content}`)
          .join("\n\n")}`,
    `Files in the project with the chunk applied:\n${runInfo.paths.map((path) => `- ${path}`).join("\n")}${more}`,
  ];
}

function commandLines(checks: Checks): string[] {
  return (["setup", "build", "test"] as const).flatMap((name) => {
    const command = checks[name];
    return command ? [`- ${name}: ${command.join(" ")}`] : [];
  });
}
