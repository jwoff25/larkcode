import { t } from "@larkcode/i18n";
import { z } from "zod";
import { ChunkIdSchema, GitShaSchema, ProjectPathSchema } from "./common.js";

/**
 * Where a planned chunk is in its life: offered, approved, partly done by the user, done entirely by the user (so it
 * is skipped rather than presented), or replaced by a re-plan.
 */
export const ChunkStatusSchema = z.enum(["pending", "presented", "approved", "partial", "skipped", "superseded"]);
export type ChunkStatus = z.infer<typeof ChunkStatusSchema>;

/** A rejected approach, kept so the chunker doesn't propose it again. */
export const AttemptSchema = z.strictObject({
  summary: z.string().min(1),
  reason: z.string().optional(),
  /**
   * `fix` when the user asked for a problem in the chunk to be fixed (`reason` says what), so the next version keeps
   * the approach and fixes it. Absent for a rejection, which asks for a different approach.
   */
  kind: z.literal("fix").optional(),
  /** The rejected chunk as it was presented (its `appliedSha`), so the same code is never offered again. */
  sha: GitShaSchema.optional(),
});
export type Attempt = z.infer<typeof AttemptSchema>;

/**
 * What kind of thing a plan item is. `type`, `constant`, `config` and `dependency` items are support: they must name,
 * in `usedBy`, the item of the same chunk that uses them, so nothing arrives before the code that needs it.
 */
export const PlanItemKindSchema = z.enum([
  "function",
  "class",
  "component",
  "route",
  "type",
  "constant",
  "config",
  "dependency",
  "script",
  "test",
  "other",
]);
export type PlanItemKind = z.infer<typeof PlanItemKindSchema>;

/** Plan item kinds that only support other code, and so must arrive with the code that uses them. */
export const SUPPORT_ITEM_KINDS: ReadonlySet<PlanItemKind> = new Set(["type", "constant", "config", "dependency"]);

/**
 * One thing a chunk adds or changes, as the chunker plans it: a function, a type, a constant, a config value, a
 * dependency. The plan keeps these so each chunk's code can be written just in time, on target, without missing
 * anything the spec needs.
 */
export const PlanItemSchema = z.strictObject({
  kind: PlanItemKindSchema,
  /** The symbol, key or package name, such as `startServer`, `RoomStatus`, `scripts.dev` or `express`. */
  name: z.string().min(1),
  file: ProjectPathSchema,
  /** `add` for something new; `change` to extend something an earlier chunk (or the project) already has. */
  action: z.enum(["add", "change"]),
  /** What it is and does: its signature, values or behaviour, in a sentence or two. */
  detail: z.string().min(1),
  /** For a support item (type, constant, config, dependency): the item in the same chunk that uses it. */
  usedBy: z.string().min(1).optional(),
});
export type PlanItem = z.infer<typeof PlanItemSchema>;

/** What a chunk added from the chat was asked for (see `PlanChunkSchema.addedFix`). */
export const AddedFixSchema = z.strictObject({
  /** The fix's id while it waited to be planned (see `QueuedFixSchema`), so it is never added twice. */
  id: z.string().min(1),
  /** What the user said, for the chunker: no design mentions it. */
  request: z.string().min(1),
  /** Set when `request` holds several separate problems, each with a chunk of its own: this one does only its part. */
  isPart: z.literal(true).optional(),
});
export type AddedFix = z.infer<typeof AddedFixSchema>;

/** One entry of `plan.json` (PLAN.md section 3). */
export const PlanChunkSchema = z.strictObject({
  id: ChunkIdSchema,
  title: z.string().min(1),
  intent: z.string().min(1),
  /** The files it changes. Only a `wholeRequest` or `addedFix` chunk that isn't written yet may have none. */
  files: z.array(ProjectPathSchema),
  estLines: z.int().nonnegative(),
  dependsOn: z.array(ChunkIdSchema),
  verify: z.string().min(1),
  status: ChunkStatusSchema,
  attempts: z.array(AttemptSchema),
  boilerplate: z.boolean(),
  /**
   * The line limit this chunk goes over, when the chunker couldn't split it under the budget and LarkCode kept the
   * closest attempt rather than fail the plan. Absent for a chunk within budget.
   */
  overBudget: z.int().positive().optional(),
  /**
   * What the chunk adds or changes, item by item. Set in plans whose code is written just in time; absent in plans
   * cut from an answer key, whose code is already written.
   */
  items: z.array(PlanItemSchema).optional(),
  /**
   * True for a small change from the chat done in one chunk, with no design or plan behind it: `intent` is the whole
   * request, `files` is a guess until the chunk is written, and it may change any file the request needs.
   */
  wholeRequest: z.literal(true).optional(),
  /**
   * Set on a fix the user asked for in the chat that had nothing to do with the chunk on show: it was added to
   * the plan, so no design mentions it, and it may change any file the fix needs.
   */
  addedFix: AddedFixSchema.optional(),
});
export type PlanChunk = z.infer<typeof PlanChunkSchema>;

/** `plan.json`: ordered chunks with unique ids, each depending only on earlier chunks. */
export const PlanSchema = z
  .strictObject({
    chunks: z.array(PlanChunkSchema),
  })
  .superRefine((plan, ctx) => {
    const seen = new Set<string>();
    plan.chunks.forEach((chunk, i) => {
      if (seen.has(chunk.id)) {
        ctx.addIssue({ code: "custom", path: ["chunks", i, "id"], message: `duplicate chunk id ${chunk.id}` });
      }
      for (const dep of chunk.dependsOn) {
        if (!seen.has(dep)) {
          ctx.addIssue({
            code: "custom",
            path: ["chunks", i, "dependsOn"],
            message: `chunk ${chunk.id} depends on ${dep}, which does not come before it`,
          });
        }
      }
      if (chunk.files.length === 0 && !chunk.wholeRequest && !chunk.addedFix) {
        ctx.addIssue({ code: "custom", path: ["chunks", i, "files"], message: `chunk ${chunk.id} lists no files` });
      }
      seen.add(chunk.id);
    });
  });
export type Plan = z.infer<typeof PlanSchema>;

/** The plan `larkcode init` writes before the planner has run. */
export function emptyPlan(): Plan {
  return { chunks: [] };
}

/**
 * What to call a chunk when talking to the user: its title, which names what the chunk is for. Falls back to its
 * number only when the plan no longer has the chunk.
 */
export function chunkName(plan: Pick<Plan, "chunks">, id: string): string {
  return plan.chunks.find((chunk) => chunk.id === id)?.title ?? t`chunk ${id}`;
}
