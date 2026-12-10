import { z } from "zod";
import { AnnotationKindSchema, LineRangeSchema } from "./chunk.js";
import { ChunkIdSchema, ProjectPathSchema } from "./common.js";

/** Most notes `margin-notes.json` keeps; the oldest are dropped first. */
export const MAX_MARGIN_NOTES = 2000;
/** Longest text one note may have. */
export const MAX_MARGIN_NOTE_TEXT = 4000;

/** Where a margin note came from: an approved chunk's annotations, or an answer in explain mode. */
export const MarginNoteSourceSchema = z.enum(["chunk", "explain"]);
export type MarginNoteSource = z.infer<typeof MarginNoteSourceSchema>;

/**
 * An explanation saved against one block of code, shown in the code browser for as long as that block is unchanged.
 * The block is identified by `blockHash`, a hash of its lines: when the lines move (code added above them) the note
 * moves with them, and when they are changed or deleted the note no longer applies and is dropped.
 */
export const MarginNoteSchema = z.strictObject({
  /** Unique within `margin-notes.json`, such as `n12`. */
  id: z.string().regex(/^n\d+$/),
  file: ProjectPathSchema,
  /** Where the block was when the note was last saved; core finds where it is now. */
  range: LineRangeSchema,
  kind: AnnotationKindSchema,
  text: z.string().min(1).max(MAX_MARGIN_NOTE_TEXT),
  source: MarginNoteSourceSchema,
  /** The chunk the note came from (source `chunk` only). */
  chunkId: ChunkIdSchema.optional(),
  /** SHA-256 (hex) of the block's lines, with line endings and trailing spaces removed, joined by "\n". */
  blockHash: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.iso.datetime(),
});
export type MarginNote = z.infer<typeof MarginNoteSchema>;

/** `.harness/margin-notes.json`: every saved explanation of the project's code, oldest first. */
export const MarginNotesSchema = z.strictObject({
  notes: z.array(MarginNoteSchema).max(MAX_MARGIN_NOTES),
});
export type MarginNotes = z.infer<typeof MarginNotesSchema>;

/** No notes yet. */
export function emptyMarginNotes(): MarginNotes {
  return { notes: [] };
}
