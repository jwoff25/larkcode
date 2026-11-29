import { z } from "zod";
import { ChunkIdSchema, ProjectPathSchema } from "./common.js";

/** One file's change within a chunk. */
export const FileChangeSchema = z.strictObject({
  file: ProjectPathSchema,
  /** A unified diff for this file. */
  patch: z.string(),
});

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

/** `chunks/NNN/chunk.json`: the code changes plus everything the UI needs to explain them. */
export const ChunkSchema = z.strictObject({
  id: ChunkIdSchema,
  changes: z.array(FileChangeSchema).min(1),
  summary: z.string().min(1),
  annotations: z.array(AnnotationSchema),
  whyNotes: z.array(WhyNoteSchema),
  /** Null for the last chunk in the plan. */
  next: NextSchema.nullable(),
  verify: z.string().min(1),
});
export type Chunk = z.infer<typeof ChunkSchema>;
