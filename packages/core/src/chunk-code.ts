import type { ModelProvider } from "@larkcode/providers";
import type { Budget, PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { FileContentSchema, refineUniquePaths } from "./answer-key.js";
import { type CheckWorktree, describeFailure } from "./checks.js";
import { checkBudget, chunkLineLimit, type OversizeChunk, oversizeWarning } from "./chunk-plan.js";
import { LarkCodeError } from "./errors.js";
import type { FileContent, GitHelper } from "./git.js";
import { type RolePrompt, runRole } from "./roles.js";
import { renderFile } from "./snapshot.js";

/** How many times the chunker may rewrite a chunk before LarkCode gives up: the first try plus two fixes. */
export const MAX_CHUNK_CODE_ROUNDS = 3;

/** The longest diff of the user's departures from the plan that goes into a prompt; the rest is cut. */
export const MAX_DEPARTURE_DIFF_CHARS = 20_000;

/** The chunker's rewrite of one chunk: the full new contents of each file it changes. */
export interface ChunkCodeOutput {
  files: FileContent[];
}

/** The rewrite's output schema for one plan chunk: whole files, each one the chunk lists. */
export function chunkCodeOutputSchema(allowedFiles: readonly string[]): z.ZodType<ChunkCodeOutput> {
  const allowed = new Set(allowedFiles);
  return z.strictObject({
    files: z
      .array(FileContentSchema)
      .min(1)
      .superRefine(refineUniquePaths)
      .superRefine((files, ctx) => {
        files.forEach((file, i) => {
          if (!allowed.has(file.path)) {
            ctx.addIssue({
              code: "custom",
              path: [i, "path"],
              message: `${file.path} isn't one of this chunk's files (${allowedFiles.join(", ")})`,
            });
          }
        });
      }),
  });
}

/** A file as it is now and as the plan expected to leave it after this chunk; undefined means it doesn't exist. */
export interface ChunkFileState {
  path: string;
  current: string | undefined;
  planned: string | undefined;
}

/** Input to the chunk-rewrite prompt. */
export interface ChunkCodePromptInput {
  spec: string;
  conventions: string;
  chunk: PlanChunk;
  files: readonly ChunkFileState[];
  /** How the project differs from what the plan expected before this chunk: a unified diff, expected → actual. */
  departures: string;
  budget: Budget;
  /** Set on a retry: the previous attempt and what was wrong with it. */
  problems?: { previous: ChunkCodeOutput; issues: readonly string[] };
}

/** The chunker's prompt for rewriting one chunk on top of the user's own changes. */
export function chunkCodePrompt(chunk: PlanChunk): RolePrompt<ChunkCodePromptInput, ChunkCodeOutput> {
  return {
    role: "chunker",
    name: "chunk_code",
    system:
      "You are the chunker in LarkCode, a coding harness that delivers a planned implementation to a human in " +
      "small chunks, each reviewed before the next.\n\n" +
      "The user has changed the project since the plan was made, so the planned code for this chunk may no longer " +
      "fit. Write this chunk's code on top of the project as it is now. Rules:\n" +
      "- The user's changes win. Keep them, follow their style and naming, and never undo them.\n" +
      "- Do what the chunk's intent says, using the planned contents as your guide, adapted to the real code.\n" +
      "- Return the full new contents of each file you change. Only change the chunk's files. Stay within the " +
      "line budget, and leave the project building.\n" +
      "- Follow the conventions the user's edits taught.\n" +
      "- If the project already does everything the intent asks, return the chunk's files unchanged.",
    schema: chunkCodeOutputSchema(chunk.files),
    render: (input) => renderChunkCodeMessages(input),
  };
}

function renderChunkCodeMessages(input: ChunkCodePromptInput): { role: "user" | "assistant"; content: string }[] {
  const { spec, conventions, chunk, files, departures, budget, problems } = input;
  const limit = chunkLineLimit(chunk, budget);
  const parts = [
    `Approved spec:\n${spec}`,
    `Conventions:\n${conventions}`,
    `This chunk (${chunk.id}): ${chunk.title}\nIntent: ${chunk.intent}\nFiles: ${chunk.files.join(", ")}\n` +
      `Line budget: at most ${limit} lines added plus removed.`,
    `How the project differs from what the plan expected before this chunk (expected → actual):\n${truncateDiff(departures)}`,
    ...chunk.attempts.map(
      (attempt) =>
        `The user rejected this approach for the chunk; don't repeat it: ${attempt.summary} (${attempt.reason ?? "no reason given"})`,
    ),
    ...files.flatMap((file) => [
      file.current === undefined ? `${file.path} doesn't exist yet.` : `Now:\n${renderFile(file.path, file.current)}`,
      file.planned === undefined
        ? `The plan doesn't create ${file.path} in this chunk.`
        : `Planned after this chunk:\n${renderFile(file.path, file.planned)}`,
    ]),
  ];
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: parts.join("\n\n") }];
  if (!problems) return messages;
  return [
    ...messages,
    { role: "assistant", content: JSON.stringify(problems.previous) },
    {
      role: "user",
      content: `That chunk didn't pass LarkCode's checks:\n${problems.issues.map((i) => `- ${i}`).join("\n")}\n\nReturn corrected files.`,
    },
  ];
}

/** A diff cut to `MAX_DEPARTURE_DIFF_CHARS` for a prompt, saying where it was cut. */
export function truncateDiff(text: string): string {
  if (text.length <= MAX_DEPARTURE_DIFF_CHARS) return text;
  return `${text.slice(0, MAX_DEPARTURE_DIFF_CHARS)}\n[... diff cut at ${MAX_DEPARTURE_DIFF_CHARS} characters]`;
}

/** Progress reported while a chunk is rewritten. */
export type ChunkCodeEvent =
  | { type: "chunk-rewriting"; round: number }
  | { type: "chunk-building" }
  | { type: "chunk-rewrite-failed"; round: number; issues: string[] }
  /** No attempt fit the line budget, so LarkCode took the one closest to it; `message` says by how much. */
  | { type: "chunk-oversize"; chunks: OversizeChunk[]; message: string };

/** What `rewriteChunk` needs. */
export interface RewriteChunkContext {
  chunker: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  /** The snapshot the chunk applies to. */
  baseSha: string;
  input: Omit<ChunkCodePromptInput, "problems">;
  onProgress: (event: ChunkCodeEvent) => void;
  signal?: AbortSignal;
}

/**
 * Has the chunker rewrite one chunk on top of the real code, commits the result on `baseSha` (objects only), and
 * checks it against the line budget and the setup and build commands. Problems go back to the chunker, up to
 * `MAX_CHUNK_CODE_ROUNDS`; the line budget is best effort, so when no rewrite fits it the one that builds and goes over
 * by the fewest lines is kept. Returns the commit, which is `baseSha`'s tree unchanged when the chunker found the
 * project already does what the chunk asks.
 * @throws LarkCodeError when the chunker fails or no rewrite passes after the last round.
 */
export async function rewriteChunk(context: RewriteChunkContext): Promise<string> {
  const { chunker, git, worktree, baseSha, input, onProgress, signal } = context;
  const prompt = chunkCodePrompt(input.chunk);
  let problems: ChunkCodePromptInput["problems"];
  let closest: { sha: string; oversize: OversizeChunk[]; excess: number } | undefined;
  for (let round = 1; round <= MAX_CHUNK_CODE_ROUNDS; round++) {
    onProgress({ type: "chunk-rewriting", round });
    const { value } = await runRole(chunker, prompt, { ...input, problems }, { signal });
    const sha = await git.commitFiles({
      base: baseSha,
      files: value.files,
      message: `LarkCode: chunk ${input.chunk.id}`,
    });
    const changedLines = await git.changedLines(baseSha, sha);
    // No change means the project already has the chunk's code: the caller skips the chunk.
    if (changedLines === 0) return sha;
    const sizes = checkBudget([input.chunk], [changedLines], input.budget);
    const issues: string[] = [];
    // An oversized rewrite is only worth building when it would beat the closest one so far.
    if (closest === undefined || sizes.excess < closest.excess) {
      onProgress({ type: "chunk-building" });
      const outcome = await worktree.run(sha, ["setup", "build"]);
      if (!outcome.ok) issues.push(`After this chunk the project doesn't build. ${describeFailure(outcome)}`);
      else if (sizes.oversize.length === 0) return sha;
      else closest = { sha, oversize: sizes.oversize, excess: sizes.excess };
    }
    issues.push(...sizes.oversize.map((o) => o.message));
    onProgress({ type: "chunk-rewrite-failed", round, issues });
    problems = { previous: value, issues };
  }
  if (closest !== undefined) {
    onProgress({ type: "chunk-oversize", chunks: closest.oversize, message: oversizeWarning(closest.oversize) });
    return closest.sha;
  }
  throw new LarkCodeError(
    `Chunk ${input.chunk.id} couldn't be rewritten to fit your changes after ${MAX_CHUNK_CODE_ROUNDS} attempts:\n` +
      `${(problems?.issues ?? []).map((i) => `  - ${i}`).join("\n")}\n` +
      `Run "larkcode next" to try again, or "larkcode back" to return to the previous chunk.`,
  );
}
