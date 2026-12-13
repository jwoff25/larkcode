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
  /** The rejected chunk as it was presented (its `appliedSha`), so the same code is never offered again. */
  sha: GitShaSchema.optional(),
});
export type Attempt = z.infer<typeof AttemptSchema>;

/** One entry of `plan.json` (PLAN.md section 3). */
export const PlanChunkSchema = z.strictObject({
  id: ChunkIdSchema,
  title: z.string().min(1),
  intent: z.string().min(1),
  files: z.array(ProjectPathSchema).min(1),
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
});
export type PlanChunk = z.infer<typeof PlanChunkSchema>;

/** `.harness/plan.json`: ordered chunks with unique ids, each depending only on earlier chunks. */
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
  return plan.chunks.find((chunk) => chunk.id === id)?.title ?? `chunk ${id}`;
}
