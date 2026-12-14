import { type Budget, type ChunkId, ChunkIdSchema, type Plan, type PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { FileContentSchema, refineUniquePaths, WritablePathSchema } from "./answer-key.js";
import { type EntryPoint, renderEntryPoints } from "./entry-points.js";
import type { FileContent } from "./git.js";
import type { RolePrompt } from "./roles.js";
import { renderFile } from "./snapshot.js";
import { writingGuide } from "./writing-guide.js";

/** The most chunks one plan may have. A request that needs more should be split into several sessions. */
export const MAX_PLAN_CHUNKS = 40;

/** How many plans the chunker may write before LarkCode gives up: the first try plus two fixes. */
export const MAX_PLAN_ROUNDS = 3;

/** One chunk as the chunker plans it. Core fills in the line count and status. */
export const PlannedChunkSchema = z.strictObject({
  id: ChunkIdSchema,
  title: z.string().min(1).max(100),
  intent: z.string().min(1),
  files: z
    .array(WritablePathSchema)
    .min(1)
    .superRefine((files, ctx) =>
      refineUniquePaths(
        files.map((path) => ({ path })),
        ctx,
      ),
    ),
  dependsOn: z.array(ChunkIdSchema),
  verify: z.string().min(1),
  boilerplate: z.boolean(),
  /** Full contents, after this chunk, of each of its files that a later chunk changes again. */
  intermediate: z.array(FileContentSchema).superRefine(refineUniquePaths),
});
export type PlannedChunk = z.infer<typeof PlannedChunkSchema>;

/**
 * How the chunker names a chunk. The title is what the user sees instead of the chunk's number everywhere, so it must
 * say what the chunk is for, not which file or module it touches.
 */
export const CHUNK_TITLE_RULE =
  "- title names the chunk's main purpose: what it accomplishes for the feature, in a short phrase (3 to 8 words) " +
  'that starts with a verb, such as "Let the AI judge score each round" or "Save drafts when the user leaves". ' +
  'Not a file, module or class name ("AI judge service", "utils.ts") and no chunk number: the user sees the title ' +
  "instead of the number, so every title in a plan must be different.";

/**
 * How the chunker orders chunks so the user can run what they have after every chunk: the files they run (a server, a
 * CLI, a script a package.json names) come first, as a minimal version that starts, and features are wired into them
 * later. Shared by the chunker, re-plan and alternative prompts.
 */
export const RUNNABLE_FIRST_RULE =
  "- Make the project runnable from the start. The files the user runs to try it (the server, CLI or app entry " +
  "point, and any file a package.json script or bin names) come in the earliest chunk they can build in, as a " +
  "minimal version that starts (a server that listens and answers a health check, a CLI that prints its help). " +
  "Adapters, providers, clients for outside services, routes and features come after, and the chunk that adds " +
  "one also wires it into the entry point, so the user can run every chunk's result. Never leave the entry point " +
  "for the end.\n" +
  "- verify only runs commands and files that exist after the chunk. Before the entry point exists, verify with " +
  "the chunk's tests or the build, not by starting the program.";

/** The chunker's plan. */
export interface ChunkPlanOutput {
  chunks: PlannedChunk[];
}

/** A problem with a plan, with the JSON path it points at (relative to the plan's root). */
export interface PlanIssue {
  path: (string | number)[];
  message: string;
}

/** Formats a chunk number as a chunk id, such as 3 → "003". */
export function chunkIdAt(index: number): ChunkId {
  return String(index + 1).padStart(3, "0");
}

/**
 * Structural problems that make a plan impossible to stage: ids out of sequence, dependencies on later chunks,
 * files the answer key doesn't change (or answer-key files no chunk delivers), and missing or extra `intermediate`
 * contents. Pure, so it runs inside schema validation and its messages go back to the model.
 */
export function planStructureIssues(chunks: readonly PlannedChunk[], answerKeyPaths: readonly string[]): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const answerKey = new Set(answerKeyPaths);
  const lastTouch = new Map<string, number>();
  chunks.forEach((chunk, i) => {
    for (const file of chunk.files) lastTouch.set(file, i);
  });

  chunks.forEach((chunk, i) => {
    const at = (...rest: (string | number)[]) => ["chunks", i, ...rest];
    const expectedId = chunkIdAt(i);
    if (chunk.id !== expectedId) {
      issues.push({
        path: at("id"),
        message: `chunk ${i + 1} must have id ${expectedId}; number chunks 001, 002, ...`,
      });
    }
    for (const dep of chunk.dependsOn) {
      if (dep >= expectedId) {
        issues.push({
          path: at("dependsOn"),
          message: `chunk ${expectedId} can only depend on earlier chunks, not ${dep}`,
        });
      }
    }
    for (const file of chunk.files) {
      if (!answerKey.has(file)) {
        issues.push({
          path: at("files"),
          message: `chunk ${expectedId} lists ${file}, which the answer key doesn't change`,
        });
      }
    }
    const intermediate = new Set(chunk.intermediate.map((f) => f.path));
    for (const path of intermediate) {
      if (!chunk.files.includes(path)) {
        issues.push({
          path: at("intermediate"),
          message: `chunk ${expectedId} gives contents for ${path}, which isn't in its files`,
        });
      }
    }
    for (const file of chunk.files) {
      const changedLater = (lastTouch.get(file) ?? i) > i;
      if (changedLater && !intermediate.has(file)) {
        issues.push({
          path: at("intermediate"),
          message: `a later chunk changes ${file} again, so chunk ${expectedId} must give its full contents after this chunk in intermediate`,
        });
      }
      if (!changedLater && intermediate.has(file)) {
        issues.push({
          path: at("intermediate"),
          message: `chunk ${expectedId} is the last to change ${file}, so its contents are the answer key's; remove it from intermediate`,
        });
      }
    }
  });

  for (const path of answerKeyPaths) {
    if (!lastTouch.has(path))
      issues.push({ path: ["chunks"], message: `no chunk delivers ${path} from the answer key` });
  }
  return issues;
}

/** The plan output schema for one answer key: shape plus `planStructureIssues`. */
export function chunkPlanOutputSchema(answerKeyPaths: readonly string[]): z.ZodType<ChunkPlanOutput> {
  return z
    .strictObject({ chunks: z.array(PlannedChunkSchema).min(1).max(MAX_PLAN_CHUNKS) })
    .superRefine((plan, ctx) => {
      for (const issue of planStructureIssues(plan.chunks, answerKeyPaths)) {
        ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }
    });
}

/**
 * What each chunk writes, in plan order: every file it lists, with its `intermediate` contents or, for the last
 * chunk to touch a file, the answer key's. Applying these in order turns the base into the answer key.
 * Assumes the plan passed `planStructureIssues`.
 */
export function chunkContents(
  chunks: readonly PlannedChunk[],
  answerKey: ReadonlyMap<string, string>,
): FileContent[][] {
  return chunks.map((chunk) =>
    chunk.files.map((path) => {
      const content = chunk.intermediate.find((f) => f.path === path)?.content ?? answerKey.get(path);
      if (content === undefined) throw new Error(`chunkContents: no contents for ${path} in chunk ${chunk.id}`);
      return { path, content };
    }),
  );
}

/** The most lines (added plus removed) a chunk may change: `boilerplateMax` for boilerplate, `targetMax` otherwise. */
export function chunkLineLimit(chunk: Pick<PlannedChunk, "boilerplate">, budget: Budget): number {
  return chunk.boilerplate ? budget.boilerplateMax : budget.targetMax;
}

/** A chunk that changes more lines than its budget allows. */
export interface OversizeChunk {
  id: ChunkId;
  lines: number;
  limit: number;
  /** What to tell the chunker: by how much, and how to fix it. */
  message: string;
}

/**
 * Chunk sizes checked against the budget. A chunk that changes nothing is a real problem (`empty`); a chunk over its
 * line budget is only flagged (`oversize`): LarkCode keeps it and warns, rather than spend another round on a split.
 */
export interface BudgetCheck {
  empty: string[];
  oversize: OversizeChunk[];
}

/** Checks chunk sizes against the budget. `changedLines[i]` belongs to `chunks[i]`. */
export function checkBudget(
  chunks: readonly Pick<PlannedChunk, "id" | "boilerplate">[],
  changedLines: readonly number[],
  budget: Budget,
): BudgetCheck {
  const empty: string[] = [];
  const oversize: OversizeChunk[] = [];
  chunks.forEach((chunk, i) => {
    const lines = changedLines[i] ?? 0;
    if (lines === 0) {
      empty.push(`Chunk ${chunk.id} changes nothing; drop it or merge it into a neighbour.`);
      return;
    }
    const limit = chunkLineLimit(chunk, budget);
    if (lines <= limit) return;
    const hint = chunk.boilerplate
      ? "Split it into smaller chunks."
      : `Split it into smaller chunks, or mark it boilerplate if it is only scaffolding, config or data (limit ${budget.boilerplateMax}).`;
    oversize.push({
      id: chunk.id,
      lines,
      limit,
      message: `Chunk ${chunk.id} changes ${lines} lines, over its budget of ${limit}. ${hint}`,
    });
  });
  return { empty, oversize };
}

/** Every size problem as a message for the chunker: chunks that change nothing, then chunks over budget. */
export function budgetIssues(
  chunks: readonly Pick<PlannedChunk, "id" | "boilerplate">[],
  changedLines: readonly number[],
  budget: Budget,
): string[] {
  const { empty, oversize } = checkBudget(chunks, changedLines, budget);
  return [...empty, ...oversize.map((o) => o.message)];
}

/** One line for the user: which chunks LarkCode kept even though they are over the line budget. */
export function oversizeWarning(oversize: readonly Pick<OversizeChunk, "id" | "lines" | "limit">[]): string {
  const list = oversize.map((o) => `${o.id} (${o.lines} lines, budget ${o.limit})`).join(", ");
  const one = oversize.length === 1;
  return `${one ? "Chunk" : "Chunks"} ${list} ${one ? "is" : "are"} over the line budget, so ${one ? "it is" : "they are"} bigger than usual.`;
}

/** The chunk with `overBudget` set to `limit`, or without it when the chunk is within budget. */
export function withOverBudget(chunk: PlanChunk, limit: number | undefined): PlanChunk {
  const { overBudget: _, ...rest } = chunk;
  return limit === undefined ? rest : { ...rest, overBudget: limit };
}

/** The most chunks a quick change from the chat should take; bigger requests get a full plan. */
export const QUICK_CHANGE_MAX_CHUNKS = 3;

/** Input to the chunk-plan prompt. */
export interface ChunkPlanPromptInput {
  spec: string;
  /** The project before the answer key, as prompt text (see `renderSnapshot`). */
  project: string;
  answerKey: readonly FileContent[];
  budget: Budget;
  /** Set when the user asked for changes at PLAN_REVIEW. */
  revision?: { plan: Plan; feedback: string };
  /** True for a quick change from the chat: as few chunks as the budget allows. */
  quick?: boolean;
  /** Files the project's scripts run that the base doesn't have yet: the chunker delivers these early. */
  entryPoints?: readonly EntryPoint[];
  /** Set on a retry: the previous plan and what was wrong with it. */
  problems?: { previous: ChunkPlanOutput; issues: readonly string[] };
}

/** The chunker's prompt for one answer key. */
export function chunkPlanPrompt(answerKeyPaths: readonly string[]): RolePrompt<ChunkPlanPromptInput, ChunkPlanOutput> {
  return {
    role: "chunker",
    name: "chunk_plan",
    system:
      "You are the chunker in LarkCode, a coding harness that delivers a finished reference implementation (the " +
      "answer key) to a human in small chunks, each reviewed and explained before the next.\n\n" +
      "Split the answer key into an ordered plan of chunks. Rules:\n" +
      "- Applying the chunks in order must turn the project into exactly the answer key, and the project must " +
      "build after every chunk. Each chunk's result is checked with the build command.\n" +
      "- Types and helpers come before the code that uses them. One concept per chunk. Tests go in the same " +
      "chunk as the code they test, or the chunk right after it. Prefer chunks that touch one file.\n" +
      "- Size chunks to the line budget; a small feature is usually 6 to 10 chunks. Number them 001, 002, ... in " +
      "order. dependsOn lists the earlier chunks a chunk builds on.\n" +
      "- files lists every file the chunk changes. Every answer-key file must be delivered by some chunk.\n" +
      "- When several chunks build up one file, every chunk except the last one to touch it gives that file's " +
      "full contents after the chunk in intermediate. Leave intermediate empty otherwise. Intermediate contents " +
      "must build.\n" +
      `${CHUNK_TITLE_RULE}\n` +
      `${RUNNABLE_FIRST_RULE}\n` +
      "- intent says what the chunk adds and why, in one or two sentences; verify is a command or a plain check " +
      "the user can run after the chunk.\n\n" +
      writingGuide("plan"),
    schema: chunkPlanOutputSchema(answerKeyPaths),
    render: (input) => renderPlanMessages(input),
  };
}

function renderPlanMessages(input: ChunkPlanPromptInput): { role: "user" | "assistant"; content: string }[] {
  const { spec, project, answerKey, budget, revision, problems, quick, entryPoints = [] } = input;
  const parts = [
    `Approved spec:\n${spec}`,
    `The project before the answer key:\n${project}`,
    `The answer key (files it adds or changes):\n${answerKey.map((f) => renderFile(f.path, f.content)).join("\n\n")}`,
    `Line budget per chunk (lines added plus removed): aim for ${budget.targetMin} to ${budget.targetMax}. A chunk ` +
      `marked boilerplate (scaffolding, config or data only) may go up to ${budget.boilerplateMax}.`,
  ];
  if (entryPoints.length > 0) {
    parts.push(
      `Entry points the project's scripts run that don't exist yet:\n${renderEntryPoints(entryPoints).join("\n")}\n` +
        "Deliver each in the earliest chunk it can build in, as a minimal version that starts, and wire later " +
        "chunks into it with intermediate contents. Until it exists, the user can't run the program to try anything.",
    );
  }
  if (quick) {
    parts.push(
      `This is a quick change the user asked for in chat, not a feature: use as few chunks as the line budget ` +
        `allows, ideally one, at most ${QUICK_CHANGE_MAX_CHUNKS}.`,
    );
  }
  if (revision) {
    parts.push(
      `The current plan:\n${JSON.stringify(revision.plan)}\n\nRevise it to address this feedback from the user: ` +
        `${revision.feedback}\nKeep chunks the feedback doesn't affect as they are.`,
    );
  }
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: parts.join("\n\n") }];
  if (!problems) return messages;
  return [
    ...messages,
    { role: "assistant", content: JSON.stringify(problems.previous) },
    {
      role: "user",
      content: `That plan didn't pass LarkCode's checks:\n${problems.issues.map((i) => `- ${i}`).join("\n")}\n\nReturn a corrected plan.`,
    },
  ];
}
