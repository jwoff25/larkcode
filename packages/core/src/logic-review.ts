import { estimateTokens, type ModelProvider } from "@larkcode/providers";
import { fileKind, isNewFile, type PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { narrate, trackActivity } from "./activity.js";
import { CHANGE_MARKS, markChanges } from "./changed-lines.js";
import { clipToTokens, promptAllowance } from "./context-window.js";
import { LarkCodeError } from "./errors.js";
import type { ExplainedFile } from "./explain.js";
import { isGeneratedPath } from "./generated-files.js";
import { type RolePrompt, runRole } from "./roles.js";
import { renderFile } from "./snapshot.js";

/** Most problems the reviewer may report for one chunk; the worst first. */
export const MAX_LOGIC_PROBLEMS = 5;

/** One thing the reviewer found wrong with a chunk whose checks pass. */
export const LogicProblemSchema = z.strictObject({
  /** `bug`: the code does the wrong thing. `missing`: something the chunk was meant to do isn't there. */
  kind: z.enum(["bug", "missing"]),
  file: z.string().trim().min(1),
  /** The line or lines at fault, copied from the file; empty for something missing. */
  quote: z.string().max(1_000),
  /** What is wrong, in a sentence or two. */
  problem: z.string().trim().min(1).max(600),
  /** For a bug, the input or steps that show it and what happens; for something missing, the requirement's words. */
  evidence: z.string().trim().min(1).max(600),
});
export type LogicProblem = z.infer<typeof LogicProblemSchema>;

export const LogicReviewSchema = z.strictObject({ problems: z.array(LogicProblemSchema).max(MAX_LOGIC_PROBLEMS) });

/** Input to the logic review prompt. */
export interface LogicReviewInput {
  spec: string;
  lld: string;
  chunk: PlanChunk;
  /** The chunks after this one, whose work must not count as missing. */
  laterChunks: readonly PlanChunk[];
  /** The files the chunk changed. */
  files: readonly ExplainedFile[];
}

/** What the prompt gets instead of the files: each as text, in as much detail as there is room for. */
type LogicPromptInput = Omit<LogicReviewInput, "files"> & { files: readonly string[] };

/** Has a second model read a chunk's code for what the build and tests can't tell. */
export const logicReviewPrompt: RolePrompt<LogicPromptInput, z.infer<typeof LogicReviewSchema>> = {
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
    "requirement's own words.\n\n" +
    "Trace the code before you report anything. Leave out style, naming, structure, comments, performance that " +
    "doesn't matter here, missing tests, what might go wrong in theory, anything a later chunk adds, and problems " +
    "the code had before this chunk. If it depends on code you can't see, assume that code is right. Most chunks " +
    "are fine: an empty list is the usual answer, and a false alarm costs more than it helps.",
  schema: LogicReviewSchema,
  render: ({ spec, lld, chunk, laterChunks, files }) => [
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
      ].join("\n\n"),
    },
  ],
};

/** Who reviews, and when to stop. */
export interface LogicReviewContext {
  reviewer: ModelProvider;
  signal?: AbortSignal;
}

/**
 * Reviews a chunk that passed its checks and returns what is wrong with it, for the chunker to fix; empty when nothing
 * is, when it changes no code, or when the reviewer fails (a chunk never fails over its review). A bug counts only
 * when its quote is really in a file the chunk changed, which drops most of what a weaker reviewer makes up.
 */
export async function reviewChunkLogic(context: LogicReviewContext, input: LogicReviewInput): Promise<string[]> {
  const { reviewer, signal } = context;
  const code = input.files.filter((file) => fileKind(file.path) === "code");
  if (code.length === 0) return [];
  const { project } = await promptAllowance(reviewer);
  try {
    const { value } = await trackActivity("Reviewing the chunk's logic", () =>
      runRole(reviewer, logicReviewPrompt, { ...input, files: renderWithin(input.files, project) }, { signal }),
    );
    return value.problems.filter((problem) => isGrounded(problem, code)).map(describeProblem);
  } catch (err) {
    if (signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    narrate(`The logic review of this chunk didn't work (${err.message.split("\n")[0]}), so I went on without it.`);
    return [];
  }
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
