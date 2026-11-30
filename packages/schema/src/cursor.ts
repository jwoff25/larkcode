import { z } from "zod";
import { ChunkIdSchema, GitShaSchema } from "./common.js";

/** Session phases from the state machine in PLAN.md section 4. */
export const PhaseSchema = z.enum([
  "INIT",
  "SPEC",
  "SPEC_REVIEW",
  "ANSWER_KEY",
  "PLAN",
  "PLAN_REVIEW",
  "GENERATE_CHUNK",
  "PRESENT",
  "QUIZ",
  "VERIFY",
  "AWAIT_DECISION",
  "RECONCILE",
  "REPLAN_REVIEW",
  "ALTERNATIVE",
  "REPLAN",
  "CHECKPOINT",
  "REWIND",
  "DONE",
]);
export type Phase = z.infer<typeof PhaseSchema>;

/** `.harness/cursor.json`: where the session is right now. */
export const CursorSchema = z.strictObject({
  /** The chunk being worked on, or null before the plan exists. */
  chunkId: ChunkIdSchema.nullable(),
  phase: PhaseSchema,
  /** The last checkpoint the user approved, or null if none has been taken yet. */
  approvedSha: GitShaSchema.nullable(),
  attempt: z.int().nonnegative(),
});
export type Cursor = z.infer<typeof CursorSchema>;
