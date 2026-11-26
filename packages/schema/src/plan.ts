import { z } from "zod";
import { ChunkIdSchema, ProjectPathSchema } from "./common.js";

export const ChunkStatusSchema = z.enum(["pending", "presented", "approved", "partial", "superseded"]);
export type ChunkStatus = z.infer<typeof ChunkStatusSchema>;

/** A rejected approach, kept so the chunker doesn't propose it again. */
export const AttemptSchema = z.strictObject({
  summary: z.string().min(1),
  reason: z.string().optional(),
});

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
});
export type PlanChunk = z.infer<typeof PlanChunkSchema>;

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

export function emptyPlan(): Plan {
  return { chunks: [] };
}
