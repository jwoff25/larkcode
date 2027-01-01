import { z } from "zod";
import { SmallChangeSchema } from "./chat.js";
import { PlanChunkSchema } from "./plan.js";

/** A queued fix's plan entry, ready to be added. It gets its chunk id when it joins the plan. */
export const PlannedFixSchema = PlanChunkSchema.omit({ id: true });
export type PlannedFix = z.infer<typeof PlannedFixSchema>;

/** Where a fix joins the plan: right after the chunk on show, or after every other chunk. */
export const FixPlaceSchema = z.enum(["next", "last"]);
export type FixPlace = z.infer<typeof FixPlaceSchema>;

/** A fix the user asked for that isn't about the chunk on show, waiting to join the plan as a chunk of its own. */
export const QueuedFixSchema = z.strictObject({
  /** Names the fix until it is a chunk, such as "fix-2". */
  id: z.string().min(1),
  title: z.string().min(1),
  /** What the user said, and what the chat found out about it. */
  request: z.string().min(1),
  /** The chat's read of it, when it sized the change up. */
  change: SmallChangeSchema.nullable(),
  estimatedLines: z.int().nonnegative(),
  /** Where the user wants it; null until they say, and it waits for that while the plan has other chunks left. */
  place: FixPlaceSchema.nullable(),
  /** Its chunks, one for each separate problem, once the chunker has planned it in the background; null until then. */
  planned: z.array(PlannedFixSchema).min(1).nullable(),
});
export type QueuedFix = z.infer<typeof QueuedFixSchema>;

/** `queued-fixes.json`: the fixes waiting to join the plan, in the order the user asked for them. */
export const QueuedFixesSchema = z.strictObject({ fixes: z.array(QueuedFixSchema) });
export type QueuedFixes = z.infer<typeof QueuedFixesSchema>;
