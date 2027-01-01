import type { ModelProvider } from "@larkcode/providers";
import type { Plan, PlannedFix, QueuedFix, Role } from "@larkcode/schema";
import { z } from "zod";
import { usableFiles } from "./chat.js";
import { CHUNK_TITLE_RULE, chunkIdAt, PROTECTED_FILES_RULE } from "./chunk-plan.js";
import { errorMessage } from "./errors.js";
import { GitHelper } from "./git.js";
import { type OutlinedChunk, OutlinedChunkSchema, outlineIssues, repairOutlineChunks } from "./outline-plan.js";
import { type RolePrompt, runRole } from "./roles.js";
import { readProjectSnapshot, renderSnapshot, workingTreeReader } from "./snapshot.js";
import { snapshotFor } from "./snapshot-fit.js";
import { writingGuide } from "./writing-guide.js";

/** The most chunks one request may become: one for each separate problem in it. */
const MAX_FIX_CHUNKS = 5;

/** What the user can do to check a fix nobody described a check for. */
const DEFAULT_VERIFY = "Try what you reported and check that it is fixed.";

/** What the fix planner is given. */
interface FixPlanInput {
  fix: QueuedFix;
  plan: Plan;
  /** The project as it is now, the chunk on show included, as prompt text. */
  project: string;
}

/** What the chunker returns for a fix: chunks of a just-in-time plan, without what code fills in. */
function fixPlanSchema(existingPaths: readonly string[]): z.ZodType<{ chunks: OutlinedChunk[] }> {
  const planned = OutlinedChunkSchema.omit({ id: true, dependsOn: true, boilerplate: true });
  return z
    .strictObject({ chunks: z.array(planned).min(1).max(MAX_FIX_CHUNKS) })
    .transform(({ chunks }) => {
      // They are checked as a plan of their own; the real ids come when they join the plan.
      const numbered = chunks.map((chunk, i) => ({ ...chunk, id: chunkIdAt(i), dependsOn: [], boilerplate: false }));
      return { chunks: repairOutlineChunks(numbered, existingPaths) };
    })
    .superRefine(({ chunks }, ctx) => {
      for (const { path, message } of outlineIssues(chunks, existingPaths)) {
        ctx.addIssue({ code: "custom", path, message });
      }
    });
}

/** Asks the chunker to plan a fix, as one chunk unless it holds separate problems, in a single short reply. */
function fixPlanPrompt(existingPaths: readonly string[]): RolePrompt<FixPlanInput, { chunks: OutlinedChunk[] }> {
  return {
    role: "chunker",
    name: "fix_plan",
    system:
      "You are the chunker in LarkCode, a coding harness that delivers a planned implementation to a human in small " +
      "chunks, each reviewed before the next.\n\n" +
      "While a chunk was on show, the user asked for a fix that has nothing to do with it. Plan that fix. " +
      "It may come before the chunks that are still pending, so don't count on what they will add. Be quick and brief, and write no code: the chunk is written later, against " +
      "the project as it is then. Rules:\n" +
      "- Plan only what the user asked for, and everything they asked for. One problem is one chunk, never split. " +
      "Problems that have nothing to do with each other get a chunk each, in the order the user gave them.\n" +
      "- intent says what is wrong and what it should be, in one or two sentences; verify is a plain check the user can " +
      "do after the chunk.\n" +
      "- items list what the chunk adds or changes, a few at most, each with its file; when a test can show the problem, " +
      "one is the test. files lists those files. estLines is your estimate of the lines it adds plus removes.\n" +
      `${CHUNK_TITLE_RULE}\n` +
      `${PROTECTED_FILES_RULE}\n\n` +
      writingGuide("plan"),
    schema: fixPlanSchema(existingPaths),
    render: ({ fix, plan, project }) => [
      {
        role: "user",
        content: [
          `The project as it is now:\n${project}`,
          `The plan's chunks:\n${plan.chunks.map((c) => `- ${c.title} (${c.status}): ${c.intent}`).join("\n")}`,
          `What the user asked for:\n${fix.request}`,
          ...(fix.change
            ? [`What the chat made of it:\n${fix.change.brief}\nFiles: ${fix.change.files.join(", ") || "not known"}`]
            : []),
        ].join("\n\n"),
      },
    ],
  };
}

/** What `planFix` needs. */
export interface PlanFixContext {
  root: string;
  plan: Plan;
  fix: QueuedFix;
  providerFor: (role: Role) => ModelProvider;
  signal?: AbortSignal;
}

/**
 * Plans a queued fix, as one chunk unless it holds separate problems. When the chunker fails, the chat's own read of
 * the fix is the plan: it says enough to write the chunk from, and the user's fix must not be lost to a model that is
 * down.
 * @throws when `signal` aborts.
 */
export async function planFix({ root, plan, fix, providerFor, signal }: PlanFixContext): Promise<PlannedFix[]> {
  const added = { status: "pending", attempts: [], addedFix: { id: fix.id, request: fix.request } } as const;
  try {
    const chunker = providerFor("chunker");
    const snapshot = await readProjectSnapshot(
      await new GitHelper(root, { signal }).listFiles(),
      workingTreeReader(root),
    );
    const shown = await snapshotFor(snapshot, [chunker], { text: fix.request, files: fix.change?.files ?? [] });
    // When the fix comes last, it may also change what the chunks before it will have added.
    const paths = [...new Set([...snapshot.paths, ...plan.chunks.flatMap((chunk) => chunk.files)])];
    const input = { fix, plan, project: renderSnapshot(shown) };
    const { value } = await runRole(chunker, fixPlanPrompt(paths), input, { signal });
    const addedFix = value.chunks.length > 1 ? { ...added.addedFix, isPart: true as const } : added.addedFix;
    return value.chunks.map(({ id: _id, ...planned }) => ({ ...planned, ...added, addedFix, attempts: [] }));
  } catch (err) {
    if (signal?.aborted) throw err;
    console.warn(`LarkCode: couldn't plan "${fix.title}", so the chat's read of it is the plan: ${errorMessage(err)}`);
    return [
      {
        title: fix.title,
        intent: fix.change?.brief.trim() || fix.request,
        files: usableFiles(fix.change?.files ?? []),
        estLines: fix.estimatedLines,
        dependsOn: [],
        verify: fix.change?.verify.trim() || DEFAULT_VERIFY,
        boilerplate: false,
        ...added,
        attempts: [],
      },
    ];
  }
}
