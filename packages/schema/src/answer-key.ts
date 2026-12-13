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
 * `.harness/answer-key.json`: where the hidden reference implementation is. Its files are stored as git commits
 * (`ANSWER_KEY_REF` and one stage per chunk), not in the working tree, so the user doesn't see them by accident.
 */
export const AnswerKeySchema = z.strictObject({
  /** The checkpoint the answer key builds on (the one taken when the spec was approved). */
  baseSha: GitShaSchema,
  sha: GitShaSchema,
  /** The files the answer key adds or changes. */
  files: z.array(ProjectPathSchema).min(1),
  checks: z.strictObject({ build: CheckStatusSchema, test: CheckStatusSchema }),
  /** One per plan chunk, in plan order. Empty until the plan is written. */
  stages: z.array(StageSchema),
});
export type AnswerKey = z.infer<typeof AnswerKeySchema>;
