import { z } from "zod";
import { CHECKPOINT_REF_PREFIX, ChunkIdSchema, GitShaSchema, HARNESS_FORMAT_VERSION } from "./common.js";
import { ModeSchema } from "./config.js";
import { PhaseSchema } from "./cursor.js";
import { DriftSchema } from "./replan.js";

const base = { ts: z.iso.datetime() };

/** `.harness/` was created (or recreated with `--force`). */
export const InitEventSchema = z.strictObject({
  ...base,
  type: z.literal("init"),
  version: z.literal(HARNESS_FORMAT_VERSION),
  mode: ModeSchema,
});

/** A checkpoint ref was written. */
export const CheckpointEventSchema = z.strictObject({
  ...base,
  type: z.literal("checkpoint"),
  sha: GitShaSchema,
  ref: z.string().startsWith(CHECKPOINT_REF_PREFIX),
  chunkId: ChunkIdSchema.nullable(),
});

/** The session moved from one phase to another. */
export const TransitionEventSchema = z.strictObject({
  ...base,
  type: z.literal("transition"),
  from: PhaseSchema,
  to: PhaseSchema,
  chunkId: ChunkIdSchema.nullable(),
});

/**
 * A re-plan was settled: approved or declined by the user, or applied without a plan change because no later chunk
 * was affected. `drift` is the metric evals track (zero when declined).
 */
export const ReplanEventSchema = z.strictObject({
  ...base,
  type: z.literal("replan"),
  chunkId: ChunkIdSchema,
  outcome: z.enum(["approved", "declined", "no-change"]),
  drift: DriftSchema,
});

/** One line of `log.jsonl`, the append-only record of every transition. */
export const LogEventSchema = z.discriminatedUnion("type", [
  InitEventSchema,
  CheckpointEventSchema,
  TransitionEventSchema,
  ReplanEventSchema,
]);
export type LogEvent = z.infer<typeof LogEventSchema>;
