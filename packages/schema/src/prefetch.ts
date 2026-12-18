import { z } from "zod";
import { ChunkSchema } from "./chunk.js";
import { ChunkIdSchema, GitShaSchema, REF_ROOT } from "./common.js";
import { PlanChunkSchema } from "./plan.js";

/** Where a prefetched or kept chunk's commit is kept, one ref per chunk id, so git never prunes it while it waits. */
export const PREFETCH_REF_PREFIX = `${REF_ROOT}prefetch/`;

/**
 * `chunks/NNN/prefetch.json`: a chunk written and explained ahead of time, so it shows the moment the user gets to it.
 * Either the next chunk of a just-in-time plan, written in the background while the user reviews the one before it,
 * or a chunk the user had already seen and then went back past (kept, in any plan). It is used only if the project,
 * when the user gets there, has exactly the files of `baseSha` and the plan entry still reads `planChunk`; otherwise
 * the chunk is written afresh.
 */
export const PrefetchSchema = z.strictObject({
  chunkId: ChunkIdSchema,
  /** The project the chunk was written on: the chunks before it, as they were presented or approved. */
  baseSha: GitShaSchema,
  /** The plan entry as it read when the chunk was written. */
  planChunk: PlanChunkSchema,
  /** The chunk, with `baseSha` and `appliedSha` relative to the speculative base above. */
  chunk: ChunkSchema,
  /**
   * True when the user had approved the chunk before going back past it: it comes back approved, with no decision
   * to make again. Absent for a chunk the user hasn't approved.
   */
  approved: z.literal(true).optional(),
});
export type Prefetch = z.infer<typeof PrefetchSchema>;
