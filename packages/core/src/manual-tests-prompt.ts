import {
  type Checks,
  type Chunk,
  type Config,
  MAX_MANUAL_TESTS,
  ManualTestSchema,
  type PlanChunk,
} from "@larkcode/schema";
import { z } from "zod";
import { type ExplainedFile, numberLines } from "./explain.js";
import type { RolePrompt } from "./roles.js";
import { writingGuide } from "./writing-guide.js";

const ManualTestsDraftShapeSchema = z.strictObject({
  note: z.string().min(1).nullable(),
  tests: z.array(ManualTestSchema.omit({ checked: true })).max(MAX_MANUAL_TESTS),
});
/** Manual tests as the explainer suggests them, before any is checked off. */
export type ManualTestsDraft = z.infer<typeof ManualTestsDraftShapeSchema>;

/** The draft's schema: no tests needs a note saying why, and no two tests may check the same thing. */
export const manualTestsDraftSchema: z.ZodType<ManualTestsDraft> = ManualTestsDraftShapeSchema.superRefine(
  (draft, ctx) => {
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
    });
  },
);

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
    "note: anything needed before the tests (such as starting the dev server), or null. When the chunk can't be " +
    "tried by hand yet (a type or helper nothing uses, say), give no tests and use note to say why and when it " +
    "can be.\n\n" +
    writingGuide("manual-tests"),
  schema: manualTestsDraftSchema,
  render: (input) => [{ role: "user", content: renderManualTestsInput(input) }],
};

function renderManualTestsInput(input: ManualTestsInput): string {
  const { spec, depth, checks, planChunk, chunk, builtSoFar, files } = input;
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
