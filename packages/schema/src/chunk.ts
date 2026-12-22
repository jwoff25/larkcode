import { z } from "zod";
import { ChunkIdSchema, GitShaSchema, ProjectPathSchema } from "./common.js";

/** One file's change within a chunk. */
export const FileChangeSchema = z.strictObject({
  file: ProjectPathSchema,
  /** A unified diff for this file. */
  patch: z.string(),
});

/** Whether a file's diff adds the file, rather than changing one that was there. */
export function isNewFile(patch: string): boolean {
  const header = patch.split("\n@@", 1)[0] ?? "";
  return /^(?:new file mode |--- \/dev\/null$)/m.test(header);
}

/** An inclusive, 1-based line range. */
export const LineRangeSchema = z
  .strictObject({
    startLine: z.int().positive(),
    endLine: z.int().positive(),
  })
  .refine((r) => r.startLine <= r.endLine, "startLine must not exceed endLine");

/** How the UI renders an annotation. */
export const AnnotationKindSchema = z.enum(["block", "line", "why", "warning"]);

/** A hover note anchored to a line range in one file. */
export const AnnotationSchema = z.strictObject({
  file: ProjectPathSchema,
  /** Post-apply line numbers. Core re-anchors them when the user edits. */
  range: LineRangeSchema,
  kind: AnnotationKindSchema,
  text: z.string().min(1),
});
export type Annotation = z.infer<typeof AnnotationSchema>;

/** The code a unit test checks: a function, method or class, with its lines when it is in the same chunk. */
export const TestedCodeSchema = z.strictObject({
  file: ProjectPathSchema,
  /** The function, method or class name, as written in the code. */
  name: z.string().min(1),
  /** Post-apply lines of the tested code; null when its file isn't one the chunk changed. */
  range: LineRangeSchema.nullable(),
});

/** A unit test (or a group of tests) the chunk adds, and the code it checks, so the UI can link the two. */
export const UnitTestSchema = z.strictObject({
  file: ProjectPathSchema,
  /** Post-apply lines of the test or test group. */
  range: LineRangeSchema,
  /** The test's name or a short description, as the test file gives it. */
  name: z.string().min(1),
  covers: TestedCodeSchema,
});
export type UnitTest = z.infer<typeof UnitTestSchema>;

/** What one of the chunk's files is for in the project, in a short sentence, shown when its tab is hovered. */
export const FilePurposeSchema = z.strictObject({
  file: ProjectPathSchema,
  purpose: z.string().min(1).max(300),
});
export type FilePurpose = z.infer<typeof FilePurposeSchema>;

/** Longest summary of a file, in characters. The explainer is asked for about 80 words (5 or 6 lines on screen). */
export const MAX_FILE_SUMMARY = 1500;

/**
 * What one of the chunk's files is for and what the code in it does, in plain language, with how it read before the
 * chunk so the UI can highlight what changed.
 */
export const FileSummarySchema = z.strictObject({
  file: ProjectPathSchema,
  /** The file as it is after the chunk. Plain text. */
  summary: z.string().min(1).max(MAX_FILE_SUMMARY),
  /** The summary as it read before the chunk; null for a file the chunk adds, or when nothing described it. */
  before: z.string().min(1).max(MAX_FILE_SUMMARY).nullable(),
});
export type FileSummary = z.infer<typeof FileSummarySchema>;

/** The folder that holds the project's top-level files, in `FolderPurpose.folder`. */
export const TOP_FOLDER = ".";

/** What a folder the chunk touches is for (the part of the project it holds), shown when its file group is hovered. */
export const FolderPurposeSchema = z.strictObject({
  /** The folder's path from the project root, or "." for the project's top folder. */
  folder: z.union([z.literal(TOP_FOLDER), ProjectPathSchema]),
  purpose: z.string().min(1).max(300),
});
export type FolderPurpose = z.infer<typeof FolderPurposeSchema>;

/** A design decision, the alternative that was considered, and why it lost. */
export const WhyNoteSchema = z.strictObject({
  decision: z.string().min(1),
  alternative: z.string().min(1),
  reason: z.string().min(1),
});

/** A preview of the following chunk and how it connects to this one. */
export const NextSchema = z.strictObject({
  title: z.string().min(1),
  summary: z.string().min(1),
  connectsVia: z.string().min(1),
});

/**
 * Where a chunk's code came from: the answer key's stage as planned, rewritten to fit the user's own changes, written
 * just in time from the plan against the real project, or a different approach written after the user rejected the
 * chunk.
 */
export const ChunkSourceSchema = z.enum(["answer-key", "regenerated", "generated", "alternative"]);
export type ChunkSource = z.infer<typeof ChunkSourceSchema>;

/** `chunks/NNN/chunk.json`: the code changes plus everything the UI needs to explain them. */
export const ChunkSchema = z.strictObject({
  id: ChunkIdSchema,
  /** A snapshot of the project just before the chunk was applied. `changes` are diffs from it. */
  baseSha: GitShaSchema,
  /** `baseSha` with the chunk's files written over it (objects only): the project as the chunk was presented. */
  appliedSha: GitShaSchema,
  source: ChunkSourceSchema,
  changes: z.array(FileChangeSchema).min(1),
  summary: z.string().min(1),
  annotations: z.array(AnnotationSchema),
  whyNotes: z.array(WhyNoteSchema),
  /** The unit tests the chunk adds and the code each checks. Absent in chunks presented before LarkCode linked them. */
  unitTests: z.array(UnitTestSchema).optional(),
  /** What each changed file is for. Absent in chunks presented before LarkCode described files. */
  filePurposes: z.array(FilePurposeSchema).optional(),
  /** What each folder the chunk touches is for. Absent in chunks presented before LarkCode described folders. */
  folderPurposes: z.array(FolderPurposeSchema).optional(),
  /** What each changed file is and does, in plain language. Absent in chunks presented before LarkCode wrote them. */
  fileSummaries: z.array(FileSummarySchema).optional(),
  /** Null for the last chunk in the plan. */
  next: NextSchema.nullable(),
  verify: z.string().min(1),
});
export type Chunk = z.infer<typeof ChunkSchema>;
