import { z } from "zod";
import { ChunkIdSchema, GitShaSchema, ProjectPathSchema, REF_ROOT } from "./common.js";

/** The answer key's commit. Like checkpoints, it lives outside `refs/heads/`, so it never shows up as a branch. */
export const ANSWER_KEY_REF = `${REF_ROOT}answer-key/final`;

/** Per-chunk stage commits live under this prefix, one ref per chunk id. */
export const ANSWER_KEY_STAGE_REF_PREFIX = `${REF_ROOT}answer-key/stages/`;

/**
 * How a check went: it ran and passed; it was skipped because the config has no command for it; it ran and failed
 * (LarkCode kept the result anyway, rather than stop the plan); or it wasn't run because an earlier check failed.
 */
export const CheckStatusSchema = z.enum(["passed", "skipped", "failed", "unchecked"]);
export type CheckStatus = z.infer<typeof CheckStatusSchema>;

/**
 * The project as it should look after one chunk: every chunk up to and including this one applied to the base.
 * The build check ran on this commit.
 */
export const StageSchema = z.strictObject({
  chunkId: ChunkIdSchema,
  sha: GitShaSchema,
  /** Lines added plus lines removed compared with the previous stage. */
  changedLines: z.int().nonnegative(),
  build: CheckStatusSchema,
});
export type Stage = z.infer<typeof StageSchema>;

/**
 * How a plan's code is written: cut in advance from a hidden answer key (`answer-key`), or written chunk by chunk
 * against the real project as the user reaches each one (`just-in-time`).
 */
export const ChunkingSchema = z.enum(["just-in-time", "answer-key"]);
export type Chunking = z.infer<typeof ChunkingSchema>;

/**
 * `.harness/answer-key.json`: where the hidden reference implementation is. Its files are stored as git commits
 * (`ANSWER_KEY_REF` and one stage per chunk), not in the working tree, so the user doesn't see them by accident.
 */
export const AnswerKeySchema = z
  .strictObject({
    /** The checkpoint the answer key builds on (the one taken when the spec was approved). */
    baseSha: GitShaSchema,
    sha: GitShaSchema,
    /** The files the answer key adds or changes. Empty for a just-in-time plan, which has no answer key. */
    files: z.array(ProjectPathSchema),
    checks: z.strictObject({ build: CheckStatusSchema, test: CheckStatusSchema }),
    /** One per plan chunk, in plan order. Empty until the plan is written. */
    stages: z.array(StageSchema),
    /**
     * How the plan's code is written. Absent in files written before just-in-time chunking, which all have an answer
     * key. A just-in-time key has no files and no stages: `sha` is `baseSha`.
     */
    chunking: ChunkingSchema.optional(),
  })
  .superRefine((key, ctx) => {
    if (key.chunking !== "just-in-time" && key.files.length === 0) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "an answer key must change at least one file" });
    }
  });
export type AnswerKey = z.infer<typeof AnswerKeySchema>;

/** Whether the plan's chunks are written just in time rather than taken from an answer key's stages. */
export function isJustInTime(answerKey: Pick<AnswerKey, "chunking">): boolean {
  return answerKey.chunking === "just-in-time";
}

/** The answer-key record of a just-in-time plan: no reference code, only the checkpoint the plan builds on. */
export function justInTimeAnswerKey(baseSha: string): AnswerKey {
  return {
    baseSha,
    sha: baseSha,
    files: [],
    checks: { build: "skipped", test: "skipped" },
    stages: [],
    chunking: "just-in-time",
  };
}
