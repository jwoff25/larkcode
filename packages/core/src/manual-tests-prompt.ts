import {
  type Checks,
  type Chunk,
  type Config,
  MAX_MANUAL_TESTS,
  ManualTestSchema,
  type PlanChunk,
} from "@larkcode/schema";
import { z } from "zod";
import { describeEntryPoint, type EntryPoint, mentionsMissingEntryPoint } from "./entry-points.js";
import { type ExplainedFile, numberLines } from "./explain.js";
import type { RolePrompt } from "./roles.js";
import { writingGuide } from "./writing-guide.js";

const ManualTestsDraftShapeSchema = z.strictObject({
  note: z.string().min(1).nullable(),
  tests: z.array(ManualTestSchema.omit({ checked: true })).max(MAX_MANUAL_TESTS),
});
/** Manual tests as the explainer suggests them, before any is checked off. */
export type ManualTestsDraft = z.infer<typeof ManualTestsDraftShapeSchema>;

/** A file the project's scripts run that isn't there yet, and the later chunk (by title) that adds it, if any. */
export interface NotRunnableYet {
  entry: EntryPoint;
  arrivesIn: string | undefined;
}

/**
 * The draft's schema: no tests needs a note saying why, no two tests may check the same thing, and no step may run an
 * entry point that isn't in the project yet (`missing`; `presentPaths` are the files that are).
 */
export function manualTestsDraftSchemaFor(
  missing: readonly EntryPoint[],
  presentPaths: readonly string[],
): z.ZodType<ManualTestsDraft> {
  return ManualTestsDraftShapeSchema.superRefine((draft, ctx) => {
    if (draft.tests.length === 0 && draft.note === null) {
      ctx.addIssue({
        code: "custom",
        path: ["note"],
        message: "with no tests, say why there is nothing to try by hand yet",
      });
    }
    const seen = new Set<string>();
    draft.tests.forEach((test, i) => {
      const title = test.title.trim().toLowerCase();
      if (seen.has(title)) {
        ctx.addIssue({ code: "custom", path: ["tests", i, "title"], message: "each test checks something different" });
      }
      seen.add(title);
      test.steps.forEach((step, j) => {
        const entry = mentionsMissingEntryPoint(step, missing, presentPaths);
        if (entry === undefined) return;
        ctx.addIssue({
          code: "custom",
          path: ["tests", i, "steps", j],
          message:
            `${entry.path} isn't in the project yet, so this step can't run (${describeEntryPoint(entry)} needs it). ` +
            "Test the chunk another way, or give no tests and say in note when it can be run.",
        });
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
}

/**
 * The explainer's prompt for the checks a user does by hand to see that a chunk works. `missing` and `presentPaths`
 * feed the schema's check that no step runs an entry point that isn't there yet.
 */
export function manualTestsPromptFor(
  missing: readonly EntryPoint[],
  presentPaths: readonly string[],
): RolePrompt<ManualTestsInput, ManualTestsDraft> {
  return { ...manualTestsPrompt, schema: manualTestsDraftSchemaFor(missing, presentPaths) };
}

/** The explainer's prompt for the checks a user does by hand to see that a chunk works. */
export const manualTestsPrompt: RolePrompt<ManualTestsInput, ManualTestsDraft> = {
  role: "explainer",
  name: "manual_tests",
  system:
    "You are the explainer in LarkCode, a coding harness that delivers code to a human in small chunks. The chunk " +
    "below is now in their files. Before they approve it, they check by hand that it works.\n\n" +
    "Suggest manual tests for this chunk: things the user does themselves (run a command, open a page, call a " +
    "function in a REPL, send a request) and what they should see. Each test has a short title, concrete steps " +
    "(exact commands and inputs, one action per step) and the expected result. Test what this chunk adds or " +
    "changes, including an edge case or failure path where it has one, using only what the project can do now: " +
    "no features from later chunks. Prefer a few sharp tests over many.\n" +
    "Never ask the user to run a file or command that doesn't exist yet. When the input lists entry points that " +
    "aren't in the project yet, don't start the program: test through the chunk's tests, a REPL or a short script " +
    "that imports the code, or give no tests and say in note which chunk makes it runnable.\n" +
    "Test only what the running program really reaches. Go by the files, not by the plan: when the input lists " +
    "new files nothing uses yet, the user can't see them by running the program (a component no page renders, a " +
    "route no router mounts), so never ask them to look for that behaviour in the app. Test that code through a " +
    "REPL, a short script or its unit tests, or give no tests for it and say in note that nothing uses it yet.\n" +
    "note: anything needed before the tests (such as starting the dev server), or null. When the chunk can't be " +
    "tried by hand yet (a type or helper nothing uses, say), give no tests and use note to say why and when it " +
    "can be.\n\n" +
    writingGuide("manual-tests"),
  schema: manualTestsDraftSchema,
  render: (input) => [{ role: "user", content: renderManualTestsInput(input) }],
};

function renderManualTestsInput(input: ManualTestsInput): string {
  const { spec, depth, checks, planChunk, chunk, builtSoFar, files, notRunnableYet = [], unwired = [] } = input;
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

function commandLines(checks: Checks): string[] {
  return (["setup", "build", "test"] as const).flatMap((name) => {
    const command = checks[name];
    return command ? [`- ${name}: ${command.join(" ")}`] : [];
  });
}
