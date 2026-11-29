import { z } from "zod";
import { StageSchema } from "./answer-key.js";
import { ChunkIdSchema, GitShaSchema, ProjectPathSchema } from "./common.js";
import { PlanChunkSchema } from "./plan.js";

/** Why the rest of the plan is re-planned: the user changed direction in their edits, or approved an alternative. */
export const ReplanTriggerSchema = z.enum(["direction-change", "alternative"]);
export type ReplanTrigger = z.infer<typeof ReplanTriggerSchema>;

/**
 * One line of a plan diff: a chunk added, removed or modified by a re-plan, or regenerated without any change.
 * Removed and modified chunks keep their old id; added chunks get a new one.
 */
export const PlanDiffEntrySchema = z.strictObject({
  kind: z.enum(["added", "removed", "modified", "unchanged"]),
  chunkId: ChunkIdSchema,
  title: z.string().min(1),
  reason: z.string().min(1),
});
export type PlanDiffEntry = z.infer<typeof PlanDiffEntrySchema>;

/** How far a re-plan moved the plan (PLAN.md section 5). Evals keep it low. */
export const DriftSchema = z.strictObject({
  chunksAdded: z.int().nonnegative(),
  chunksRemoved: z.int().nonnegative(),
  chunksModified: z.int().nonnegative(),
  /** Lines added plus removed between the previous answer key and the new one, outside `.harness/`. */
  answerKeyLines: z.int().nonnegative(),
});
export type Drift = z.infer<typeof DriftSchema>;

/**
 * Where a re-plan is: requested (the chunk was approved and the new plan isn't written yet), proposed (waiting for
 * the user), approved, or declined (the old plan stays).
 */
export const ReplanStatusSchema = z.enum(["requested", "proposed", "approved", "declined"]);
export type ReplanStatus = z.infer<typeof ReplanStatusSchema>;

/**
 * A proposed minimal re-plan of the chunks after the trigger. Only chunks touched by the change (`affected`) were
 * regenerated; the rest keep their ids and contents.
 */
export const ReplanProposalSchema = z
  .strictObject({
    /** The answer key's commit before the re-plan, for the drift count. */
    previousAnswerKeySha: GitShaSchema,
    /** Files where the project departs from what the plan expected after the trigger chunk. */
    changedFiles: z.array(ProjectPathSchema),
    affected: z.array(ChunkIdSchema),
    /** Every chunk after the trigger in the proposed plan, in order. */
    chunks: z.array(PlanChunkSchema),
    /** One stage per entry of `chunks`, chained from the re-plan's `baseSha`. */
    stages: z.array(StageSchema),
    diff: z.array(PlanDiffEntrySchema),
    drift: DriftSchema,
  })
  .superRefine((proposal, ctx) => {
    if (proposal.stages.length !== proposal.chunks.length) {
      ctx.addIssue({ code: "custom", path: ["stages"], message: "there must be one stage per chunk" });
      return;
    }
    proposal.stages.forEach((stage, i) => {
      if (stage.chunkId !== proposal.chunks[i]?.id) {
        ctx.addIssue({
          code: "custom",
          path: ["stages", i, "chunkId"],
          message: "stages must follow the chunks' order",
        });
      }
    });
  });
export type ReplanProposal = z.infer<typeof ReplanProposalSchema>;

/** `.harness/replan.json`: the latest re-plan of the rest of the plan after a change in chunk `chunkId`. */
export const ReplanSchema = z
  .strictObject({
    /** The approved chunk whose change triggered the re-plan. */
    chunkId: ChunkIdSchema,
    triggers: z.array(ReplanTriggerSchema).min(1),
    /** What changed, one line each: the spec changes, or the rejected approach and the one that replaced it. */
    reasons: z.array(z.string().min(1)).min(1),
    /** The checkpoint taken when that chunk was approved. The new stages build on it. */
    baseSha: GitShaSchema,
    status: ReplanStatusSchema,
    /** Null until the re-planner has run. */
    proposal: ReplanProposalSchema.nullable(),
  })
  .refine(
    (replan) => replan.status === "requested" || replan.status === "declined" || replan.proposal !== null,
    "a proposed or approved re-plan needs its proposal",
  );
export type Replan = z.infer<typeof ReplanSchema>;
