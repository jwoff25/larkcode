import { describe, expect, it } from "vitest";
import {
  emptyMarginNotes,
  MAX_MARGIN_NOTE_TEXT,
  type MarginNote,
  MarginNoteSchema,
  MarginNotesSchema,
} from "./index.js";

const note = (overrides: Partial<MarginNote> = {}): MarginNote => ({
  id: "n1",
  file: "src/main.ts",
  range: { startLine: 3, endLine: 9 },
  kind: "block",
  text: "Parses the flags, then runs the command.",
  source: "chunk",
  chunkId: "002",
  blockHash: "a".repeat(64),
  createdAt: "2026-12-10T10:00:00.000Z",
  ...overrides,
});

describe("margin-notes.json", () => {
  it("accepts notes from chunks and from explain mode", () => {
    const notes = { notes: [note(), note({ id: "n2", source: "explain", chunkId: undefined })] };
    expect(MarginNotesSchema.parse(notes)).toEqual(notes);
    expect(MarginNotesSchema.parse(emptyMarginNotes())).toEqual({ notes: [] });
  });

  it("refuses a bad id, hash, path, range or overlong text", () => {
    expect(MarginNoteSchema.safeParse(note({ id: "x1" })).success).toBe(false);
    expect(MarginNoteSchema.safeParse(note({ blockHash: "abc" })).success).toBe(false);
    expect(MarginNoteSchema.safeParse(note({ file: "../outside.ts" })).success).toBe(false);
    expect(MarginNoteSchema.safeParse(note({ range: { startLine: 9, endLine: 3 } })).success).toBe(false);
    expect(MarginNoteSchema.safeParse(note({ text: "x".repeat(MAX_MARGIN_NOTE_TEXT + 1) })).success).toBe(false);
  });
});
