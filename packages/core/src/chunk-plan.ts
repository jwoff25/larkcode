import { t } from "@larkcode/i18n";
import { type Budget, type ChunkId, ChunkIdSchema, type Plan, type PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { type EntryPoint, renderEntryPoints } from "./entry-points.js";
import { ENV_FILES_RULE } from "./env-files.js";
import { FileContentSchema, refineUniquePaths, WritablePathSchema } from "./file-content.js";
import type { ChunkLines, FileContent } from "./git.js";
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

/** Which files a plan may not list, and how it adds settings. */
export const PROTECTED_FILES_RULE =
  "- Never list a file inside a .git folder: it holds git's own state. Any other file the " +
  "work needs is fine, env files included. When code needs a setting or key, the chunk adds it to the env file " +
  "the project loads (such as .env) and to .env.example, and verify says what real value, if any, the user puts in. " +
  ENV_FILES_RULE;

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
  "- Every chunk wires in what it adds, in any language: a new module, component, page, route, handler, command " +
  "or class is imported and mounted, registered, routed or called by the code that runs, in the same chunk. List " +
  "the file that does that (the entry point, router, parent component, main module or registry) in the chunk's " +
  "files, with a change item for the wiring. A stub or placeholder standing in for later work is replaced by the " +
  "chunk that builds the real thing, so that chunk lists the stub's file too. Never leave new code that nothing " +
  "uses for a later chunk to connect: its verify step couldn't be done.\n" +
  "- verify only runs commands and files that exist after the chunk. Before the entry point exists, verify with " +
  "the chunk's tests or the build, not by starting the program.";

/**
 * How the chunker divides the work: the way a programmer builds a feature by hand, forwards from what runs, one piece
 * of behaviour at a time, rather than backwards from the finished design. Shared by the chunker and re-plan prompts.
 */
export const HUMAN_ORDER_RULE =
  "- Divide the work the way a programmer writes it by hand, not the way it looks from above when finished. Work " +
  "forwards by functionality: start from what runs and add one working piece of behaviour per chunk, following " +
  "the program's flow. Never work backwards from the design (all types first, then all helpers, then the code " +
  "that uses them).\n" +
  "- Split a big file across chunks by functionality. A file's first chunk sets it up: imports, the class or " +
  "module, its interfaces and types, and the functions as stubs (empty bodies, placeholder returns, or 'not " +
  "implemented' errors). Each later chunk fills in one related group of functions (say connection handling, then " +
  "the debater actions, then the spectator actions), with intermediate contents for the file after each chunk. " +
  "Never deliver a large file whole when its parts are separate behaviours.\n" +
  "- An interface (or abstract class, protocol, trait) comes in the same chunk as a class or function that " +
  "implements it. Its bodies may be stubs when the real logic belongs to a later chunk.\n" +
  "- A type, helper, constant or config value arrives in the first chunk whose code uses it, not earlier. Shared " +
  "constants and config files start with what that chunk needs and grow as later chunks add their values.\n" +
  "- Build and run commands (package.json scripts, Gradle or Maven tasks, Makefile targets, Dockerfiles, CI) and " +
  "dependencies arrive in the chunk where the code they build or run is ready. A manifest starts with only what " +
  "its first chunk needs.\n" +
  "- Unit tests go in the same chunk as the function they test, never a later one: a test file grows chunk by " +
  "chunk and only holds tests for code that exists and works at that point. Test lines don't count against the " +
  "line budget, so never drop or defer tests to fit it.\n" +
  "- Smoke test as you go: every chunk leaves the project compiling, and its tests passing. LarkCode builds each " +
  "chunk's result and runs the tests after every chunk that changes a test.";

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

/** The most lines (added plus removed) a change may take for the chat to do it in one chunk without asking. */
export const SMALL_CHANGE_MAX_LINES = 200;

/** The one chunk of a small change (see `startSmallChange`), or undefined when `plan` was planned in chunks. */
export function smallChangeOf(plan: Plan): PlanChunk | undefined {
  // Fixes added from the chat since don't make it a planned task.
  const [only, ...others] = plan.chunks.filter((chunk) => !chunk.addedFix);
  return only?.wholeRequest && others.length === 0 ? only : undefined;
}

/** What a chunk's line limit depends on. */
type SizedChunk = Pick<PlanChunk, "boilerplate" | "wholeRequest" | "addedFix">;

/**
 * The most lines (added plus removed) a chunk may change: `boilerplateMax` for boilerplate, `SMALL_CHANGE_MAX_LINES`
 * for a small change done in one chunk or a fix added from the chat, `targetMax` otherwise.
 */
export function chunkLineLimit(chunk: SizedChunk, budget: Budget): number {
  if (chunk.wholeRequest || chunk.addedFix) return Math.max(SMALL_CHANGE_MAX_LINES, budget.targetMax);
  return chunk.boilerplate ? budget.boilerplateMax : budget.targetMax;
}

/**
 * The line budget as a chunker prompt states it. A soft target, said to be one: "at most N lines" sent thinking models
 * into recounting their draft over and over, trimming a line here and there, until the reply hit the output limit
 * and the chunk failed. LarkCode measures the size itself, and an oversized chunk that works is kept.
 */
export function lineBudgetLine(limit: number): string {
  return (
    `Line budget: up to about ${limit} lines added plus removed (tests don't count). It's a guide, not a hard limit: ` +
    "LarkCode measures the chunk itself, so don't count lines while you work, and never cut what the chunk needs to " +
    "save a few."
  );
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

/** The lines the budget counts: every changed line except those in test files. */
export function budgetedLines(lines: ChunkLines): number {
  return lines.total - lines.tests;
}

/**
 * Checks chunk sizes against the budget. `lines[i]` belongs to `chunks[i]`. Test lines make a chunk non-empty but
 * don't count towards its budget, so a chunk is never split or trimmed to fit its tests.
 */
export function checkBudget(
  chunks: readonly (Pick<PlannedChunk, "id"> & SizedChunk)[],
  lines: readonly ChunkLines[],
  budget: Budget,
): BudgetCheck {
  const empty: string[] = [];
  const oversize: OversizeChunk[] = [];
  chunks.forEach((chunk, i) => {
    const changed = lines[i] ?? { total: 0, tests: 0 };
    if (changed.total === 0) {
      empty.push(`Chunk ${chunk.id} changes nothing; drop it or merge it into a neighbour.`);
      return;
    }
    const counted = budgetedLines(changed);
    const limit = chunkLineLimit(chunk, budget);
    if (counted <= limit) return;
    const hint = chunk.boilerplate
      ? "Split it into smaller chunks."
      : `Split it into smaller chunks, or mark it boilerplate if it is only scaffolding, config or data (limit ${budget.boilerplateMax}).`;
    oversize.push({
      id: chunk.id,
      lines: counted,
      limit,
      message: `Chunk ${chunk.id} changes ${counted} lines outside its tests, over its budget of ${limit}. ${hint}`,
    });
  });
  return { empty, oversize };
}

/** Every size problem as a message for the chunker: chunks that change nothing, then chunks over budget. */
export function budgetIssues(
  chunks: readonly Pick<PlannedChunk, "id" | "boilerplate">[],
  lines: readonly ChunkLines[],
  budget: Budget,
): string[] {
  const { empty, oversize } = checkBudget(chunks, lines, budget);
  return [...empty, ...oversize.map((o) => o.message)];
}

/** One line for the user: which chunks LarkCode kept even though they are over the line budget. */
export function oversizeWarning(oversize: readonly Pick<OversizeChunk, "id" | "lines" | "limit">[]): string {
  const list = oversize.map((o) => t`${o.id} (${o.lines} lines, budget ${o.limit})`).join(", ");
  const one = oversize.length === 1;
  return t`${one ? t`Chunk` : t`Chunks`} ${list} ${one ? "is" : "are"} over the line budget, so ${one ? t`it is` : t`they are`} bigger than usual.`;
}

/** The chunk with `overBudget` set to `limit`, or without it when the chunk is within budget. */
export function withOverBudget(chunk: PlanChunk, limit: number | undefined): PlanChunk {
  const { overBudget: _, ...rest } = chunk;
  return limit === undefined ? rest : { ...rest, overBudget: limit };
}

/** Tells the chunker how to split a request the user asked to have split by feature, with no design to review. */
export const SPLIT_BY_FEATURE_RULE =
  "The user asked for this in chat, to be split into chunks by feature: one chunk for each separate feature or fix " +
  "they asked for, and no more chunks than that unless one is far over the line budget.";

/** Input to the chunk-plan prompt. */
export interface ChunkPlanPromptInput {
  spec: string;
  /** The project before the answer key, as prompt text (see `renderSnapshot`). */
  project: string;
  answerKey: readonly FileContent[];
  budget: Budget;
  /** Set when the user asked for changes at PLAN_REVIEW. */
  revision?: { plan: Plan; feedback: string };
  /** For a plan written afresh after starting over: what the user asked for in the new plan. */
  guidance?: string;
  /** True for a request from the chat split by feature: one chunk for each (see `SPLIT_BY_FEATURE_RULE`). */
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
      "build after every chunk.\n" +
      `${HUMAN_ORDER_RULE}\n` +
      "- One piece of behaviour per chunk. A chunk may touch several files when that behaviour needs them, such as " +
      "a function, its test and the line that wires it in.\n" +
      "- Size chunks to the line budget; the number of chunks follows from the work, and work that fits one chunk is " +
      "one chunk. Number them 001, 002, ... in order. dependsOn lists the earlier chunks a chunk builds on.\n" +
      "- files lists every file the chunk changes. Every answer-key file must be delivered by some chunk.\n" +
      "- When several chunks build up one file, every chunk except the last one to touch it gives that file's " +
      "full contents after the chunk in intermediate. Leave intermediate empty otherwise. Intermediate contents " +
      "must build.\n" +
      `${CHUNK_TITLE_RULE}\n` +
      `${RUNNABLE_FIRST_RULE}\n` +
      `${PROTECTED_FILES_RULE}\n` +
      "- intent says what the chunk adds and why, in one or two sentences; verify is a command or a plain check " +
      "the user can run after the chunk.\n\n" +
      writingGuide("plan"),
    schema: chunkPlanOutputSchema(answerKeyPaths),
    render: (input) => renderPlanMessages(input),
    draftOf: ({ problems }) => problems?.previous,
  };
}

function renderPlanMessages(input: ChunkPlanPromptInput): { role: "user" | "assistant"; content: string }[] {
  const { spec, project, answerKey, budget, revision, guidance, problems, quick, entryPoints = [] } = input;
  const parts = [
    `Approved spec:\n${spec}`,
    `The project before the answer key:\n${project}`,
    `The answer key (files it adds or changes):\n${answerKey.map((f) => renderFile(f.path, f.content)).join("\n\n")}`,
    `Line budget per chunk (lines added plus removed, not counting test files): aim for ${budget.targetMin} to ` +
      `${budget.targetMax}. A chunk marked boilerplate (scaffolding, config or data only) may go up to ` +
      `${budget.boilerplateMax}.`,
  ];
  if (entryPoints.length > 0) {
    parts.push(
      `Entry points the project's scripts run that don't exist yet:\n${renderEntryPoints(entryPoints).join("\n")}\n` +
        "Deliver each in the earliest chunk it can build in, as a minimal version that starts, and wire later " +
        "chunks into it with intermediate contents. Until it exists, the user can't run the program to try anything.",
    );
  }
  if (quick) parts.push(SPLIT_BY_FEATURE_RULE);
  if (guidance) {
    parts.push(
      `The user threw away the previous plan and wants a completely new one, written from scratch from the design above ` +
        `(don't try to recreate an earlier plan). Their instructions for it: ${guidance}`,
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
      content: `That plan didn't pass LarkCode's checks:\n${problems.issues.map((i) => `- ${i}`).join("\n")}\n\nCorrect it.`,
    },
  ];
}
