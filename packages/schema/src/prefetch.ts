import { z } from "zod";
import { ChunkSchema } from "./chunk.js";
import { ChunkIdSchema, GitShaSchema, REF_ROOT } from "./common.js";
import { PlanChunkSchema } from "./plan.js";

/** Where a prefetched chunk's commit is kept, one ref per chunk id, so git never prunes it while it waits. */
export const PREFETCH_REF_PREFIX = `${REF_ROOT}prefetch/`;

/**
 * `chunks/NNN/prefetch.json`: the next chunk of a just-in-time plan, written and explained in the background while
 * the user reviews the one before it. It is used only if the project, when the user moves on, is exactly `baseSha`
 * and the plan entry still reads `planChunk`; otherwise the chunk is written afresh.
 */
export const PrefetchSchema = z.strictObject({
  chunkId: ChunkIdSchema,
  /** The project the chunk was written on: the previous chunk as it was presented. */
  baseSha: GitShaSchema,
  /** The plan entry as it read when the chunk was written. */
  planChunk: PlanChunkSchema,
  /** The chunk, with `baseSha` and `appliedSha` relative to the speculative base above. */
  chunk: ChunkSchema,
});
export type Prefetch = z.infer<typeof PrefetchSchema>;
