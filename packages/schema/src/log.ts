import { z } from "zod";
import {
  CHECKPOINT_REF_PREFIX,
  ChunkIdSchema,
  GitShaSchema,
  HARNESS_FORMAT_VERSION,
  LEGACY_REF_ROOT,
} from "./common.js";
import { ModeSchema, RoleSchema } from "./config.js";
import { PhaseSchema } from "./cursor.js";
import { DriftSchema } from "./replan.js";

/** The longest `retryReason` kept in the log. */
export const MAX_RETRY_REASON = 2_000;

const base = { ts: z.iso.datetime() };

/** LarkCode's state was created (or recreated with `--force`). */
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
  /** Logs written before the rename name the checkpoint by its old ref, which stays readable. */
  ref: z.union([z.string().startsWith(CHECKPOINT_REF_PREFIX), z.string().startsWith(`${LEGACY_REF_ROOT}checkpoints/`)]),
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

/**
 * A chunk's quiz was settled for now: a round passed or failed (with its score), or the user skipped the quiz where
 * quizzes are optional.
 */
export const QuizEventSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    ...base,
    type: z.literal("quiz"),
    chunkId: ChunkIdSchema,
    outcome: z.enum(["passed", "failed"]),
    /** 1-based round number. */
    round: z.int().positive(),
    score: z.number().min(0).max(1),
  }),
  z.strictObject({ ...base, type: z.literal("quiz"), chunkId: ChunkIdSchema, outcome: z.literal("skipped") }),
]);

/**
 * A chunk's manual tests were settled: every one checked off (`passed`, with how many there were), or skipped where
 * manual tests are optional.
 */
export const ManualTestsEventSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    ...base,
    type: z.literal("manual-tests"),
    chunkId: ChunkIdSchema,
    outcome: z.literal("passed"),
    count: z.int().nonnegative(),
  }),
  z.strictObject({ ...base, type: z.literal("manual-tests"), chunkId: ChunkIdSchema, outcome: z.literal("skipped") }),
]);

/**
 * One request to a role's model, so a slow step can be traced to its calls: `ms` from the request to the end of the
 * reply (thinking included), and `outcome` `failed` when the request itself failed (a reply that didn't match the
 * schema is still `ok`: it is retried as another call).
 */
export const ModelCallEventSchema = z.strictObject({
  ...base,
  type: z.literal("model-call"),
  role: RoleSchema,
  /** What the role was asked for, such as `chunk_code` or `chunk_plan`. */
  name: z.string().min(1),
  ms: z.int().nonnegative(),
  outcome: z.enum(["ok", "failed"]),
  /** The model, as `<provider>:<model>`. Absent in logs written before it was recorded. */
  model: z.string().min(1).optional(),
  /** About how many tokens the prompt was, by LarkCode's own estimate: for providers that don't report a count. */
  promptTokens: z.int().nonnegative().optional(),
  /** Every input token, cached or not. */
  inputTokens: z.int().nonnegative().optional(),
  outputTokens: z.int().nonnegative().optional(),
  /** The input tokens read from the provider's prompt cache. */
  cacheReadTokens: z.int().nonnegative().optional(),
  /** The input tokens written to the provider's prompt cache. */
  cacheWriteTokens: z.int().nonnegative().optional(),
  /** Set when the model reached its thinking limit and was asked again: about how many tokens the first request sent. */
  stoppedInputTokens: z.int().nonnegative().optional(),
  /** The tools the reply called, in order, such as `edit_file`: what a step of a chunk did. */
  tools: z.array(z.string()).optional(),
  /** The chunk it was asked for, while one is written or fixed: the next one is often written during this one's fixes. */
  chunkId: ChunkIdSchema.optional(),
  /** Set when the model was asked again: what was wrong with its last reply. */
  retryReason: z.string().max(MAX_RETRY_REASON).optional(),
});

/** One check command run in the temporary worktree, with how long it took and how it ended. */
export const CheckRunEventSchema = z.strictObject({
  ...base,
  type: z.literal("check"),
  step: z.enum(["setup", "build", "test"]),
  ms: z.int().nonnegative(),
  /** Null when the command was killed: timed out or aborted. */
  exitCode: z.int().nullable(),
});

/** A throwaway test a model had run, kept so what it did can be looked up: its code is part of no chunk. */
export const TrialEventSchema = z.strictObject({
  ...base,
  type: z.literal("trial"),
  path: z.string(),
  /** The start of its code. */
  content: z.string(),
  exitCode: z.int().nullable(),
});

/** One line of `log.jsonl`, the append-only record of every transition, model call and check run. */
export const LogEventSchema = z.discriminatedUnion("type", [
  InitEventSchema,
  CheckpointEventSchema,
  TransitionEventSchema,
  ReplanEventSchema,
  QuizEventSchema,
  ManualTestsEventSchema,
  ModelCallEventSchema,
  CheckRunEventSchema,
  TrialEventSchema,
]);
export type LogEvent = z.infer<typeof LogEventSchema>;
