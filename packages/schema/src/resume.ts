import { z } from "zod";
import { ChatTriggerSchema } from "./chat.js";
import { CommandSchema } from "./config.js";

/** Most entries `resume.json` keeps; once full, nothing more is saved for that step. */
export const MAX_RESUME_ENTRIES = 500;
/** Most characters of a reply's reasoning that are kept with it; the start is dropped first. */
export const MAX_RESUME_REASONING = 20_000;

/** A check step, as `CheckWorktree` runs them. */
export const CheckStepSchema = z.enum(["setup", "build", "test"]);

/** How a command ended. */
const SavedCommandResultSchema = z.strictObject({
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  output: z.string(),
  /** The lines naming a failure, from the whole output (see `failureLines` in core). */
  failureLines: z.array(z.string()).optional(),
  /** The start of an output too long to keep whole. */
  head: z.string().optional(),
});

/** How check steps ended on one tree: all passed (or had no command), or the first that failed and its output. */
export const SavedCheckOutcomeSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), passed: z.array(CheckStepSchema), skipped: z.array(CheckStepSchema) }),
  z.strictObject({
    ok: z.literal(false),
    step: CheckStepSchema,
    command: CommandSchema,
    result: SavedCommandResultSchema,
  }),
]);

/**
 * One finished piece of work in a step that was interrupted: a model's reply, how the check commands ended on one
 * tree, how a single command such as one test ended, or the user's answer to one of the planner's questions.
 */
export const ResumeEntrySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reply"),
    text: z.string(),
    finishReason: z.enum(["stop", "length", "content-filter", "tool-calls", "error", "interrupted", "other"]),
    /** The reply's token counts, so a chunk that goes on still knows what it has cost. */
    usage: z
      .strictObject({
        inputTokens: z.number().optional(),
        outputTokens: z.number().optional(),
        cacheReadTokens: z.number().optional(),
        cacheWriteTokens: z.number().optional(),
      })
      .optional(),
    reasoning: z.string().max(MAX_RESUME_REASONING).optional(),
    /** The tools the reply called, and the whole turn as its provider recorded it. */
    toolCalls: z
      .array(z.strictObject({ id: z.string(), name: z.string(), input: z.unknown(), problem: z.string().optional() }))
      .optional(),
    turn: z.unknown().optional(),
  }),
  z.strictObject({ kind: z.literal("check"), outcome: SavedCheckOutcomeSchema }),
  z.strictObject({ kind: z.literal("command"), result: SavedCommandResultSchema }),
  z.strictObject({ kind: z.literal("answer"), answer: z.string() }),
]);
export type ResumeEntry = z.infer<typeof ResumeEntrySchema>;

/**
 * `resume.json`: what a long step (writing the spec, the answer key, the plan, a chunk) had finished when it
 * was cancelled, the app was closed or the model couldn't be reached. Running the same step again reuses each entry whose request is unchanged
 * instead of asking the model again, so it picks up where it stopped. Entries are keyed by a hash of exactly what
 * was asked, so an entry is only ever reused for the same question. Removed once the session moves on.
 */
export const ResumeJournalSchema = z.strictObject({
  /** The message or button that started the interrupted step, so the app can offer to run it again. */
  trigger: ChatTriggerSchema,
  updatedAt: z.iso.datetime(),
  entries: z
    .record(z.string().regex(/^[0-9a-f]{64}#\d+$/), ResumeEntrySchema)
    .refine((entries) => Object.keys(entries).length <= MAX_RESUME_ENTRIES, `at most ${MAX_RESUME_ENTRIES} entries`),
});
export type ResumeJournal = z.infer<typeof ResumeJournalSchema>;
