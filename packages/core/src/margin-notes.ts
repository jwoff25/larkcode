import { createHash } from "node:crypto";
import { resolve } from "node:path";
import {
  type Annotation,
  type Chunk,
  MAX_MARGIN_NOTE_TEXT,
  MAX_MARGIN_NOTES,
  type MarginNote,
  type MarginNoteSource,
} from "@larkcode/schema";
import type { GitHelper } from "./git.js";
import { type FileReader, workingTreeReader } from "./snapshot.js";
import { HarnessStore } from "./store.js";

type LineRange = MarginNote["range"];

/** A note to save: what it says and the lines it explains, before core anchors it to the code. */
export interface MarginNoteDraft {
  file: string;
  range: LineRange;
  kind: Annotation["kind"];
  text: string;
  source: MarginNoteSource;
  chunkId?: string;
  /** The file as the note was written against: the range is read from this text. */
  content: string;
}

/** What `saveMarginNotes` did. */
export interface SavedMarginNotes {
  saved: MarginNote[];
  /** Drafts not saved: blank blocks, ranges outside the file, or code that has changed since. */
  skipped: number;
}

/** A file's lines as notes compare them: no line endings, no trailing spaces; a final newline adds no line. */
export function noteLines(content: string): string[] {
  const lines = content.split("\n").map((line) => line.replace(/\s+$/, ""));
  if (content.endsWith("\n")) lines.pop();
  return lines;
}

/** The hash that identifies a block of lines (see `MarginNoteSchema.blockHash`). */
export function hashBlock(lines: readonly string[]): string {
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/**
 * Where the block a note explains is in `lines` now: where it was, else the identical block nearest to there.
 * Undefined when the block was changed or deleted, so the note no longer applies.
 */
export function locateBlock(
  lines: readonly string[],
  note: Pick<MarginNote, "range" | "blockHash">,
): LineRange | undefined {
  const length = note.range.endLine - note.range.startLine + 1;
  const matchesAt = (start: number) =>
    start >= 1 &&
    start + length - 1 <= lines.length &&
    hashBlock(lines.slice(start - 1, start - 1 + length)) === note.blockHash;
  if (matchesAt(note.range.startLine)) return note.range;
  let best: number | undefined;
  for (let start = 1; start + length - 1 <= lines.length; start++) {
    if (!matchesAt(start)) continue;
    if (best === undefined || Math.abs(start - note.range.startLine) < Math.abs(best - note.range.startLine)) {
      best = start;
    }
  }
  return best === undefined ? undefined : { startLine: best, endLine: best + length - 1 };
}

/**
 * The notes that still apply to the files as `read` returns them, each with the range its block is at now. Notes on
 * changed or deleted code are left out.
 */
export async function liveNotes(notes: readonly MarginNote[], read: FileReader): Promise<MarginNote[]> {
  const files = new Map<string, string[] | undefined>();
  for (const file of new Set(notes.map((n) => n.file))) {
    const content = await read(file);
    files.set(file, content === undefined ? undefined : noteLines(content));
  }
  return notes.flatMap((note) => {
    const lines = files.get(note.file);
    const range = lines && locateBlock(lines, note);
    return range ? [{ ...note, range }] : [];
  });
}

/**
 * The project's saved notes that still apply to its working tree, oldest first, optionally only those on `file`.
 * Reading changes nothing on disk: notes on changed code are dropped the next time notes are saved.
 */
export async function readMarginNotes(projectRoot: string, file?: string): Promise<MarginNote[]> {
  const root = resolve(projectRoot);
  const { notes } = await new HarnessStore(root).readMarginNotes();
  return liveNotes(file === undefined ? notes : notes.filter((n) => n.file === file), workingTreeReader(root));
}

/**
 * Anchors `drafts` to the code they explain and adds them to `margin-notes.json`, dropping notes whose code has
 * changed since. A draft whose block has changed in the working tree since it was written is skipped, as is one on
 * blank lines. A new note on exactly the same block replaces an identical old one, and one from a chunk replaces that
 * chunk's earlier note on the block (the chunk was approved again after a step back). Saves to one project are
 * serialised, so concurrent saves can't drop each other's notes.
 */
export function saveMarginNotes(
  projectRoot: string,
  drafts: readonly MarginNoteDraft[],
  options: { now?: () => Date } = {},
): Promise<SavedMarginNotes> {
  const root = resolve(projectRoot);
  return serialised(root, async () => {
    const now = options.now ?? (() => new Date());
    const store = new HarnessStore(root);
    const read = workingTreeReader(root);
    const existing = await liveNotes((await store.readMarginNotes()).notes, read);
    const createdAt = now().toISOString();
    let nextId = nextNoteNumber(existing);
    let kept = existing;
    const saved: MarginNote[] = [];
    for (const draft of drafts) {
      const note = await anchor(draft, read);
      if (!note) continue;
      const recorded: MarginNote = { id: `n${nextId}`, ...note, createdAt };
      nextId += 1;
      saved.push(recorded);
      kept = [...kept.filter((old) => !replaces(note, old)), recorded];
    }
    const notes = kept.slice(-MAX_MARGIN_NOTES);
    await store.writeMarginNotes({ notes });
    const stored = saved.filter((note) => notes.includes(note));
    return { saved: stored, skipped: drafts.length - stored.length };
  });
}

/**
 * Saves an approved chunk's annotations as notes, read against the chunk as it was presented. Annotations on code the
 * user has changed since are skipped.
 */
export async function saveChunkNotes(
  projectRoot: string,
  git: GitHelper,
  chunk: Chunk,
  options: { now?: () => Date } = {},
): Promise<SavedMarginNotes> {
  const contents = new Map<string, string | undefined>();
  for (const file of new Set(chunk.annotations.map((a) => a.file))) {
    contents.set(file, await git.tryShowFile(chunk.appliedSha, file));
  }
  const drafts = chunk.annotations.flatMap((annotation): MarginNoteDraft[] => {
    const content = contents.get(annotation.file);
    if (content === undefined) return [];
    return [{ ...annotation, source: "chunk", chunkId: chunk.id, content }];
  });
  return saveMarginNotes(projectRoot, drafts, options);
}

async function anchor(
  draft: MarginNoteDraft,
  read: FileReader,
): Promise<Omit<MarginNote, "id" | "createdAt"> | undefined> {
  const lines = noteLines(draft.content);
  const { startLine, endLine } = draft.range;
  if (startLine < 1 || endLine > lines.length || startLine > endLine) return undefined;
  const block = lines.slice(startLine - 1, endLine);
  if (block.every((line) => line === "")) return undefined;
  const blockHash = hashBlock(block);
  const current = await read(draft.file);
  const range = current === undefined ? undefined : locateBlock(noteLines(current), { range: draft.range, blockHash });
  if (!range) return undefined;
  const text = draft.text.trim().slice(0, MAX_MARGIN_NOTE_TEXT);
  if (text === "") return undefined;
  return {
    file: draft.file,
    range,
    kind: draft.kind,
    text,
    source: draft.source,
    ...(draft.chunkId === undefined ? {} : { chunkId: draft.chunkId }),
    blockHash,
  };
}

/** True when `note` makes `old` redundant: the same block, and the same text or the same chunk's earlier note. */
function replaces(note: Omit<MarginNote, "id" | "createdAt">, old: MarginNote): boolean {
  if (old.file !== note.file || old.blockHash !== note.blockHash) return false;
  if (old.range.startLine !== note.range.startLine || old.kind !== note.kind) return false;
  if (old.text === note.text) return true;
  return note.source === "chunk" && old.source === "chunk" && old.chunkId === note.chunkId;
}

function nextNoteNumber(notes: readonly MarginNote[]): number {
  let max = 0;
  for (const note of notes) max = Math.max(max, Number(note.id.slice(1)));
  return max + 1;
}

/** The save in progress per project, so saves run one after another. */
const saving = new Map<string, Promise<unknown>>();

async function serialised<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = saving.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  saving.set(key, run);
  try {
    return await run;
  } finally {
    if (saving.get(key) === run) saving.delete(key);
  }
}
