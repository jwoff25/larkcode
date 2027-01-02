import { t } from "@larkcode/i18n";
import { estimateTokens, type ModelProvider } from "@larkcode/providers";
import { fileKind, isNewFile, type PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { narrate, trackActivity } from "./activity.js";
import { CHANGE_MARKS, markChanges } from "./changed-lines.js";
import { clipToTokens, promptAllowance } from "./context-window.js";
import { LarkCodeError } from "./errors.js";
import type { ExplainedFile } from "./explain.js";
import { WritablePathSchema } from "./file-content.js";
import { isGeneratedPath } from "./generated-files.js";
import { type RolePrompt, runRole } from "./roles.js";
import type { SingleTestRun } from "./single-test.js";
import { renderFile } from "./snapshot.js";

/** Most problems the reviewer may report for one chunk; the worst first. */
export const MAX_LOGIC_PROBLEMS = 5;

/**
 * Text the model is asked to keep within `max` characters, and that is cut there when it doesn't: writing a whole
 * review again to say the same in fewer words helps nobody.
 */
function clippedText(max: number, min = 1) {
  return z
    .string()
    .trim()
    .min(min)
    .overwrite((text) => (text.length > max ? `${text.slice(0, max - 1)}…` : text))
    .meta({ maxLength: max });
}

/** One thing the reviewer found wrong with a chunk whose checks pass. */
export const LogicProblemSchema = z.strictObject({
  /** `bug`: the code does the wrong thing. `missing`: something the chunk was meant to do isn't there. */
  kind: z.enum(["bug", "missing"]),
  file: z.string().trim().min(1),
  /** The line or lines at fault, copied from the file; empty for something missing. */
  quote: z.string().max(1_000),
  /** What is wrong, in a sentence or two. */
  problem: clippedText(600),
  /** For a bug, the input or steps that show it and what happens; for something missing, the requirement's words. */
  evidence: clippedText(600),
});
export type LogicProblem = z.infer<typeof LogicProblemSchema>;

export const LogicReviewSchema = z.strictObject({ problems: z.array(LogicProblemSchema).max(MAX_LOGIC_PROBLEMS) });

/** One thing the chunk has to do, and what the reviewer found when it followed it through the code. */
const RequirementCheckSchema = z.strictObject({
  /** The requirement, in the design's or the chunk's own words. */
  requirement: clippedText(400),
  /** A concrete input or use of it, one that code easily gets wrong, and what the code does with it, step by step. */
  trace: clippedText(1_500),
  isMet: z.boolean(),
});

/** Most requirements a thorough review lists for one chunk. */
const MAX_REQUIREMENTS = 12;

/** A problem with a test file that shows it, so LarkCode can see for itself. */
const ProvableProblemSchema = LogicProblemSchema.extend({
  /** The sentence of the design or request the code breaks, copied word for word; empty for a crash or the like. */
  requirement: clippedText(600, 0).nullish(),
  test: z.strictObject({ path: WritablePathSchema, content: z.string().min(1) }).nullish(),
  /** Asked last, as writing a problem down is often what shows that it isn't one. */
  stillStands: z.boolean().nullish(),
});
type ProvableProblem = z.infer<typeof ProvableProblemSchema>;

/** A thorough review: every requirement on its own, then what is wrong. */
const ThoroughLogicReviewSchema = z
  .strictObject({
    // Only there to make the reviewer trace each one, so more than it was asked for are no reason to ask again.
    requirements: z.array(RequirementCheckSchema).meta({ maxItems: MAX_REQUIREMENTS }),
    problems: z.array(ProvableProblemSchema).max(MAX_LOGIC_PROBLEMS),
  })
  .transform(({ problems }) => ({ problems }));

/** Input to the logic review prompt. */
export interface LogicReviewInput {
  spec: string;
  lld: string;
  chunk: PlanChunk;
  /** The chunks after this one, whose work must not count as missing. */
  laterChunks: readonly PlanChunk[];
  /** The files the chunk changed. */
  files: readonly ExplainedFile[];
  /** On a second look: what the first one sent back, which the chunk has been changed for since. */
  sentBack?: readonly string[];
}

/** What the prompt gets instead of the files: each as text, in as much detail as there is room for. */
type LogicPromptInput = Omit<LogicReviewInput, "files"> & { files: readonly string[] };

/** Has a second model read a chunk's code for what the build and tests can't tell. */
export const logicReviewPrompt: RolePrompt<LogicPromptInput, { problems: ProvableProblem[] }> = {
  role: "planner",
  name: "logic_review",
  system:
    "You review one chunk of code in LarkCode, a coding harness that delivers an implementation in small chunks. The " +
    "chunk already builds and passes the project's tests, and a person reads it next. Find only what would make a " +
    "careful engineer send it back:\n" +
    "- bug: code that does the wrong thing for input or use that will really happen (a wrong condition, a lost error, " +
    "a race, data that is dropped or shown wrongly, a security hole). Quote the lines from the file exactly, and give " +
    "the concrete input or steps and the wrong result.\n" +
    "- missing: something this chunk's intent or items ask for that its code doesn't do. Quote nothing, and give the " +
    "requirement's own words. Look for things connected at one end only: an event that is sent and nothing listens " +
    "to, a notice or state that is shown and nothing sets, a value that is computed and nothing reads. Each is " +
    "missing its other end, unless a later chunk is there to add it.\n\n" +
    "Trace the code before you report anything. Leave out style, naming, structure, comments, performance that " +
    "doesn't matter here, missing tests, what might go wrong in theory, anything a later chunk adds, and problems " +
    "the code had before this chunk. Leave out how things look and where they are on the screen too: another review " +
    "compares those with the approved mocks, which win over the design's words. Leave out lockfiles " +
    "(Cargo.lock, package-lock.json and the like), also one that is missing or out of date: LarkCode writes them " +
    "after this review, and the author can't. If it depends on code you can't see, assume that code is right. Most chunks " +
    "are fine: an empty list is the usual answer, and a false alarm costs more than it helps.",
  schema: LogicReviewSchema,
  render: ({ spec, lld, chunk, laterChunks, files, sentBack = [] }) => [
    {
      role: "user",
      content: [
        `${chunk.wholeRequest ? "The request" : "The High Level Design"}:\n${spec}`,
        ...(lld.trim() === "" ? [] : [`The Low Level Design:\n${lld}`]),
        `This chunk: ${chunk.title}\nIntent: ${chunk.intent}\nItems:\n` +
          ((chunk.items ?? [])
            .map((item) => `- ${item.action} ${item.name} in ${item.file}: ${item.detail}`)
            .join("\n") || "- (none listed: follow the intent)"),
        laterChunks.length === 0
          ? "This is the last chunk."
          : `Later chunks, not part of this review:\n${laterChunks.map((c) => `- ${c.title}: ${c.intent}`).join("\n")}`,
        `What the chunk changes:\n\n${files.join("\n\n")}`,
        ...(sentBack.length === 0
          ? []
          : [
              "This is your second look. The chunk was changed after these were sent back:\n" +
                `${sentBack.map((issue) => `- ${issue}`).join("\n")}\n` +
                "Report the ones that are still wrong, and bugs the changes brought in; nothing else. The chunker may " +
                "have left one as it was because the code is right: trace it again before you repeat it.",
            ]),
      ].join("\n\n"),
    },
  ],
};

/** `logicReviewPrompt`, but the reviewer has to go through what the chunk must do one by one, not judge it as a whole. */
const thoroughLogicReviewPrompt: RolePrompt<LogicPromptInput, { problems: ProvableProblem[] }> = {
  ...logicReviewPrompt,
  system:
    `${logicReviewPrompt.system}\n\n` +
    "Fill in `requirements` first. List each thing this chunk has to do, from its intent, its items and the parts of " +
    "the design about it, including limits, error cases, formats and what must stay as it was. For each, take one " +
    "concrete input that code easily gets wrong (empty, null for an option, the boundary itself, a duplicate, a bad value, a second call) " +
    "and follow it through the code, line by line, to its actual result. Compare that with the requirement's words, " +
    "not with what the code seems to intend or what its tests expect: they were written by the same author. Every " +
    "requirement that isn't met is also a problem.\n\n" +
    "For anything that reacts to a person or an event, also follow what comes right after it, with the input still " +
    "going on or coming again: the key is still down in the next frame, the click is a double click, the message is " +
    "sent twice. A state that is entered and left again at once, back and forth, is a bug.\n\n" +
    "Where the chunk takes out existing code, what that code did is a requirement too, unless the chunk is asked to " +
    "change it: compare each condition, default and order in the lines taken out with what does that job now, for " +
    "the same unusual input. Something the request says goes wrong in one place also has to be right wherever else " +
    "the project does the same thing.\n\n" +
    "Look at how the tests get to their result as well. A trick only the test needs (keeping the program alive, waiting " +
    "a little longer, resetting something inside, catching an error nobody expects) often hides what goes wrong for a " +
    "real caller. A loop in a test that ends only when the code is right hangs the checks once it isn't.\n\n" +
    "Copy the words each problem breaks into `requirement`. Read them again before you report it: where they allow " +
    "what the code does, or say nothing about it, it isn't a problem, however you would have done it yourself.\n\n" +
    "Prove what you report where the project has tests like the ones you see: give `test`, a whole new test file with " +
    "its own name beside them, in their style, that fails only because of this problem. LarkCode runs it, and drops " +
    "a problem whose test passes. Leave it null when a short test can't show the problem.\n\n" +
    "Last, read each problem as you wrote it and set `stillStands`: false when it turned out not to be one.",
  schema: ThoroughLogicReviewSchema,
};

/**
 * How long a thorough review may think before it goes through the requirements in its answer. On 48 chunks with known
 * faults it found the same ones as with twice as much, in just over half the time.
 */
const REVIEW_THINKING_TOKENS = 5_000;

/** Who reviews, how, and when to stop. */
export interface LogicReviewContext {
  reviewer: ModelProvider;
  /** `thorough` (with the lean start) has every requirement traced on its own. Default `standard`. */
  depth?: "standard" | "thorough";
  /** Runs a test the reviewer wrote on the chunk. Unset: its problems are taken at their word. */
  runTest?: (test: { path: string; content: string }) => Promise<SingleTestRun>;
  /** How long a thorough review may think, for the bench. Default `REVIEW_THINKING_TOKENS`; see `TextRequest.maxThinkingTokens`. */
  maxThinkingTokens?: number;
  signal?: AbortSignal;
}

/**
 * Reviews a chunk that passed its checks and returns what is wrong with it, for the chunker to fix; empty when nothing
 * is, when it changes no code, or when the reviewer fails (a chunk never fails over its review). A bug counts only
 * when its quote is really in a file the chunk changed, which drops most of what a weaker reviewer makes up.
 */
export async function reviewChunkLogic(context: LogicReviewContext, input: LogicReviewInput): Promise<string[]> {
  const { reviewer, depth, runTest, maxThinkingTokens = REVIEW_THINKING_TOKENS, signal } = context;
  // Tracing each requirement in the answer is most of the thinking: on 48 chunks with known faults, less thought before
  // it found the same ones. None at all missed a third of them.
  const effort = depth === "thorough" ? "low" : undefined;
  const prompt = depth === "thorough" ? thoroughLogicReviewPrompt : logicReviewPrompt;
  const code = input.files.filter((file) => fileKind(file.path) === "code");
  if (code.length === 0) return [];
  const { project } = await promptAllowance(reviewer);
  let found: ProvableProblem[];
  try {
    const { value } = await trackActivity(t`Reviewing the chunk's logic`, () =>
      runRole(
        reviewer,
        prompt,
        { ...input, files: renderWithin(input.files, project) },
        { signal, effort, maxThinkingTokens },
      ),
    );
    found = value.problems.filter((problem) => problem.stillStands !== false && isGrounded(problem, code));
  } catch (err) {
    if (signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    narrate(t`The logic review of this chunk didn't work (${err.message.split("\n")[0]}), so I went on without it.`);
    return [];
  }
  const issues: string[] = [];
  // One at a time: they share a worktree.
  for (const problem of found) {
    const run = problem.test ? await runTest?.(problem.test) : undefined;
    if (run?.result !== "passes")
      issues.push(
        describeProblem(problem) + brokenRequirement(problem) + (proofOf(problem, run) || (runTest ? UNPROVEN : "")),
      );
  }
  return issues;
}

/** For a problem in a project whose tests could have shown it. */
const UNPROVEN = " No test has shown this: make sure it is real before you change anything.";

/** The words a bug breaks, for the chunker to judge it by; one that is missing something already has them. */
function brokenRequirement({ kind, requirement }: ProvableProblem): string {
  return kind === "bug" && requirement ? ` It breaks: “${requirement}”` : "";
}

/** The test that shows a problem, for the chunker to run and keep; "" when none did. */
function proofOf({ test }: ProvableProblem, run: SingleTestRun | undefined): string {
  if (!test || run?.result !== "fails") return "";
  return `\nThis test fails because of it:\n${renderFile(test.path, test.content)}\nIts output:\n${run.output}`;
}

/**
 * The changed files as prompt text in about `maxTokens` together, each once: a code file whole with its changes marked
 * while there is room, and otherwise only its diff.
 */
function renderWithin(files: readonly ExplainedFile[], maxTokens: number): string[] {
  let room = maxTokens;
  return files.map((file) => {
    const whole = fileKind(file.path) === "code" ? renderWhole(file) : undefined;
    const text = whole !== undefined && estimateTokens(whole) <= room / 2 ? whole : renderDiff(file, room / 2);
    room = Math.max(0, room - estimateTokens(text));
    return text;
  });
}

function renderWhole({ path, content, patch }: ExplainedFile): string | undefined {
  if (content === undefined) return undefined;
  if (isNewFile(patch)) return `New file. ${renderFile(path, content)}`;
  const marked = markChanges({ content, patch }, false);
  return marked && `Changed file, whole; ${CHANGE_MARKS}. ${renderFile(path, marked)}`;
}

function renderDiff({ path, patch }: ExplainedFile, maxTokens: number): string {
  if (isGeneratedPath(path)) return `${path} changed too; it is generated, so it isn't shown.`;
  return `Diff of ${path}:\n${clipToTokens(patch, Math.floor(maxTokens))}`;
}

function isGrounded({ kind, file, quote }: LogicProblem, files: readonly ExplainedFile[]): boolean {
  if (kind === "missing") return true;
  const content = files.find(({ path }) => path === file)?.content;
  if (content === undefined || quote.trim() === "") return false;
  // Quoted from the text with the changes marked, a line may still have its mark.
  return [quote, quote.replace(/^[+ ] /gm, "")].some((text) => squash(content).includes(squash(text)));
}

/** `text` with runs of whitespace as one space: models often reindent what they quote. */
function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function describeProblem({ kind, file, quote, problem, evidence }: LogicProblem): string {
  return kind === "missing"
    ? `Missing from the chunk, in ${file}: ${problem} The requirement: ${evidence}`
    : `Bug in ${file}, at \`${squash(quote)}\`: ${problem} How it shows: ${evidence}`;
}
