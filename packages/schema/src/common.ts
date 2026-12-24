import { z } from "zod";

/** Version of the format LarkCode's state has on disk. Bump it when a file's shape changes incompatibly. */
export const HARNESS_FORMAT_VERSION = 1;

/** Chunk ids are zero-padded, three-digit strings such as "003". */
export const ChunkIdSchema = z.string().regex(/^\d{3}$/, "chunk id must be three digits, e.g. 003");
export type ChunkId = z.infer<typeof ChunkIdSchema>;

/** Every ref LarkCode writes lives under this prefix, outside `refs/heads/`, so none of them appear as branches. */
export const REF_ROOT = "refs/larkcode/";

/**
 * Where those refs lived before the product was renamed from Stepwise. Core moves them to `REF_ROOT` the first time it
 * touches the repository, so projects started under the old name keep their checkpoints and answer key.
 */
export const LEGACY_REF_ROOT = "refs/stepwise/";

/** Checkpoint refs live under this prefix. */
export const CHECKPOINT_REF_PREFIX = `${REF_ROOT}checkpoints/`;

/** A full 40-character (SHA-1) or 64-character (SHA-256) git object id. */
export const GitShaSchema = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, "expected a full git object id");

/** Paths inside the project are relative, use forward slashes, and never climb out of the project. */
export const ProjectPathSchema = z
  .string()
  .min(1)
  .refine((p) => !p.startsWith("/") && !/^[A-Za-z]:/.test(p) && !p.includes("\\"), "must be a relative POSIX path")
  .refine((p) => !p.split("/").includes(".."), "must stay inside the project");
