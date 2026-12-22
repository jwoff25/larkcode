import { z } from "zod";
import { MAX_FILE_SUMMARY } from "./chunk.js";
import { ProjectPathSchema } from "./common.js";

/** Most files `file-summaries.json` describes; the ones described longest ago are dropped first. */
export const MAX_SAVED_FILE_SUMMARIES = 5000;

/** The summary of one project file, as the last approved chunk that changed the file left it. */
export const SavedFileSummarySchema = z.strictObject({
  file: ProjectPathSchema,
  summary: z.string().min(1).max(MAX_FILE_SUMMARY),
  /** SHA-256 (hex) of the file the summary describes, so a client can tell when the file has changed since. */
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SavedFileSummary = z.infer<typeof SavedFileSummarySchema>;

/** `.harness/file-summaries.json`: what each file LarkCode has written is for, at most one entry per file. */
export const FileSummariesSchema = z.strictObject({
  files: z.array(SavedFileSummarySchema).max(MAX_SAVED_FILE_SUMMARIES),
});
export type FileSummaries = z.infer<typeof FileSummariesSchema>;
