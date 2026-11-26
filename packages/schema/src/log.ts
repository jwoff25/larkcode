import { z } from "zod";
import { ChunkIdSchema, GitShaSchema, HARNESS_FORMAT_VERSION } from "./common.js";
import { ModeSchema } from "./config.js";
import { PhaseSchema } from "./cursor.js";

const base = { ts: z.iso.datetime() };

export const InitEventSchema = z.strictObject({
  ...base,
  type: z.literal("init"),
  version: z.literal(HARNESS_FORMAT_VERSION),
  mode: ModeSchema,
});

export const CheckpointEventSchema = z.strictObject({
  ...base,
  type: z.literal("checkpoint"),
  sha: GitShaSchema,
  ref: z.string().startsWith("refs/stepwise/"),
  chunkId: ChunkIdSchema.nullable(),
});

export const TransitionEventSchema = z.strictObject({
  ...base,
  type: z.literal("transition"),
  from: PhaseSchema,
  to: PhaseSchema,
  chunkId: ChunkIdSchema.nullable(),
});

/** One line of `log.jsonl`, the append-only record of every transition. */
export const LogEventSchema = z.discriminatedUnion("type", [
  InitEventSchema,
  CheckpointEventSchema,
  TransitionEventSchema,
]);
export type LogEvent = z.infer<typeof LogEventSchema>;
