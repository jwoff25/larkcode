import { type Message, msg } from "@larkcode/i18n";
import { type EditCategory, EditCategorySchema, type Hunk, HunkIdSchema, type PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { refineUniquePaths } from "./file-content.js";
import { FILE_CHANGES_RULE, FileChangeSchema, resolveChange } from "./file-edits.js";
import type { FileContent } from "./git.js";
import type { RolePrompt } from "./roles.js";
import { renderFile } from "./snapshot.js";
import { writingGuide } from "./writing-guide.js";

/** The longest hunk shown to the reconciler; the rest is cut. */
export const MAX_HUNK_CHARS = 4_000;

/**
 * The most hunk text one review request shows. Later hunks are named with their line counts instead: a review of a
 * big edit (a vendored file, a mass rename) otherwise sends hundreds of thousands of tokens for one classification.
 */
export const MAX_HUNKS_TOTAL_CHARS = 60_000;

/** The most edited-file text one review request shows; files past it are named, and their hunks still show the edit. */
export const MAX_EDITED_FILES_TOTAL_CHARS = 80_000;

const modelItemBase = {
  hunks: z.array(HunkIdSchema).min(1),
  summary: z.string().min(1),
  confidence: z.number().min(0).max(1),
};

/** One classified group of hunks as the reconciler returns it. Core turns it into a review item. */
const ReconcilerItemSchema = z.discriminatedUnion("category", [
  z.strictObject({ ...modelItemBase, category: z.literal("style"), convention: z.string().min(1) }),
  z.strictObject({
    ...modelItemBase,
    category: z.literal("bug"),
    problem: z.string().min(1),
    /** The fix, as small edits to the files its hunks touch, or null when the reconciler can't propose one. */
    fix: z.strictObject({ files: z.array(FileChangeSchema).min(1).superRefine(refineUniquePaths) }).nullable(),
  }),
  z.strictObject({ ...modelItemBase, category: z.literal("partial"), missing: z.string().min(1) }),
  z.strictObject({
    ...modelItemBase,
    category: z.literal("early-work"),
    chunkId: z.string(),
    completeness: z.enum(["full", "partial"]),
  }),
  z.strictObject({ ...modelItemBase, category: z.literal("direction-change"), specChange: z.string().min(1) }),
  z.strictObject({ ...modelItemBase, category: z.literal("ambiguous"), question: z.string().min(1) }),
]);
type ReconcilerReplyItem = z.infer<typeof ReconcilerItemSchema>;
type BugReply = Extract<ReconcilerReplyItem, { category: "bug" }>;

/** A classified group of hunks, with a bug's fix as whole files. */
export type ReconcilerItem =
  | Exclude<ReconcilerReplyItem, { category: "bug" }>
  | (Omit<BugReply, "fix"> & { fix: { files: FileContent[] } | null });

/** The reconciler's output: every hunk in exactly one item. */
export interface ReconcilerOutput {
  items: ReconcilerItem[];
}

/** What the output schema checks the reconciler's items against. */
export interface ReconcilerSchemaOptions {
  hunks: readonly Hunk[];
  /** The edited files as they are now, which a fix's edits apply to. */
  editedFiles: readonly EditedFile[];
  /** Chunks after the current one that aren't done yet: the only ones early work can belong to. */
  laterChunkIds: readonly string[];
  /** Set when the user has said what the edit is: there must be one item, of this category. */
  answer?: EditCategory;
  /** Set when the user answered in their own words: there must be one item, of whatever category they describe. */
  ownAnswer?: OwnAnswer;
}

/** The user's answer, in their own words, to the reconciler's question about an edit. */
export interface OwnAnswer {
  /** The question they were answering. */
  question: string;
  /** What they said. */
  text: string;
}

/**
 * The reconciler's output schema: every hunk is in exactly one item, early work names a later chunk that isn't done,
 * and a bug fix only rewrites files its hunks touch.
 */
export function reconcilerOutputSchema(options: ReconcilerSchemaOptions): z.ZodType<ReconcilerOutput> {
  const { hunks, editedFiles, laterChunkIds, answer, ownAnswer } = options;
  const contents = new Map(editedFiles.map((file) => [file.path, file.content]));
  const fileOf = new Map(hunks.map((h) => [h.id, h.file]));
  return z
    .strictObject({ items: z.array(ReconcilerItemSchema).min(1) })
    .superRefine(({ items }, ctx) => {
      const counts = new Map(hunks.map((h) => [h.id, 0]));
      items.forEach((item, i) => {
        for (const id of item.hunks) {
          const count = counts.get(id);
          if (count === undefined) {
            ctx.addIssue({ code: "custom", path: ["items", i, "hunks"], message: `there is no hunk ${id}` });
          } else {
            counts.set(id, count + 1);
          }
        }
        if (item.category === "early-work" && !laterChunkIds.includes(item.chunkId)) {
          ctx.addIssue({
            code: "custom",
            path: ["items", i, "chunkId"],
            message: `early work must belong to a later chunk that isn't done yet: ${laterChunkIds.join(", ") || "there are none"}`,
          });
        }
        if (item.category === "bug" && item.fix) {
          const allowed = new Set(item.hunks.map((id) => fileOf.get(id)));
          item.fix.files.forEach((file, j) => {
            if (!allowed.has(file.path)) {
              ctx.addIssue({
                code: "custom",
                path: ["items", i, "fix", "files", j, "path"],
                message: `a fix may only change the files its hunks touch: ${[...allowed].join(", ")}`,
              });
              return;
            }
            const fixed = resolveChange(file, contents.get(file.path));
            if (!fixed.ok) {
              ctx.addIssue({ code: "custom", path: ["items", i, "fix", "files", j, "edits"], message: fixed.problem });
            }
          });
        }
      });
      for (const [id, count] of counts) {
        if (count !== 1) {
          ctx.addIssue({
            code: "custom",
            path: ["items"],
            message: `put hunk ${id} in exactly one item (it is in ${count})`,
          });
        }
      }
      if (answer !== undefined && (items.length !== 1 || items[0]?.category !== answer)) {
        ctx.addIssue({
          code: "custom",
          path: ["items"],
          message: `the user says this is ${answer}: return one ${answer} item`,
        });
      }
      if (ownAnswer !== undefined && items.length !== 1) {
        ctx.addIssue({
          code: "custom",
          path: ["items"],
          message: "the user answered about these edits as one: return one item covering every hunk",
        });
      }
    })
    .transform(({ items }) => ({ items: items.map((item) => withWholeFix(item, contents)) }));
}

/** `item` with its fix's edits applied, which the schema has already checked. */
function withWholeFix(item: ReconcilerReplyItem, contents: ReadonlyMap<string, string | undefined>): ReconcilerItem {
  if (item.category !== "bug") return item;
  if (item.fix === null) return { ...item, fix: null };
  const files = item.fix.files.flatMap((change) => {
    const fixed = resolveChange(change, contents.get(change.path));
    return fixed.ok ? [{ path: change.path, content: fixed.content }] : [];
  });
  return { ...item, fix: { files } };
}

/** A file the user edited, as it reads now; undefined when they deleted it. */
export interface EditedFile {
  path: string;
  content: string | undefined;
}

/** Input to the reconciler's prompt. */
export interface ReconcilePromptInput {
  spec: string;
  conventions: string;
  chunk: PlanChunk;
  /** The chunk as presented: one unified diff per file. */
  presented: readonly string[];
  laterChunks: readonly PlanChunk[];
  hunks: readonly Hunk[];
  editedFiles: readonly EditedFile[];
  /** Set when the user has answered what the edit is. */
  answer?: EditCategory;
  /** Set when the user answered the question about the edit in their own words. */
  ownAnswer?: OwnAnswer;
}

/** The reconciler's prompt: classify the user's edits to a presented chunk. */
export function reconcilePrompt(options: ReconcilerSchemaOptions): RolePrompt<ReconcilePromptInput, ReconcilerOutput> {
  return {
    role: "reconciler",
    name: "edit_review",
    system:
      "You are the reconciler in LarkCode, a coding harness that delivers a planned implementation to a human in " +
      "small chunks. The user reviewed the current chunk and edited the code. Their edits always win: you classify " +
      "them so LarkCode can adapt, and you never undo them.\n\n" +
      "Group the hunks you are given into items (related hunks together; every hunk in exactly one item) and give " +
      "each a category:\n" +
      "- style: a difference in style that doesn't change behaviour (naming, formatting, idiom). Give the " +
      "convention as one line future chunks should follow.\n" +
      "- bug: the edit introduces a mistake. Describe the problem, and give fix as the smallest change to the files " +
      "the edit touches, keeping everything else the user wrote; or null if you can't fix it safely. " +
      `${FILE_CHANGES_RULE}\n` +
      "- partial: the user started changing the chunk's code and left it unfinished. Say what is missing.\n" +
      "- early-work: the user wrote code that a later chunk of the plan would add. Name that chunk, and whether " +
      "they did all of it (full) or part (partial).\n" +
      "- direction-change: the user deliberately changed what is being built or how. Give the spec change as one " +
      "decisions-log entry.\n" +
      "- ambiguous: you can't tell. Ask the user one short question.\n" +
      "confidence is how sure you are of the category, from 0 to 1. Be honest: LarkCode asks the user when you " +
      "aren't sure.\n\n" +
      writingGuide("review"),
    schema: reconcilerOutputSchema(options),
    render: (input) => [{ role: "user", content: renderReconcileInput(input) }],
  };
}

function renderReconcileInput(input: ReconcilePromptInput): string {
  const { spec, conventions, chunk, presented, laterChunks, hunks, editedFiles, answer, ownAnswer } = input;
  const later =
    laterChunks.length === 0
      ? "None: this is the last chunk still to do."
      : laterChunks.map((c) => `- ${c.id}: ${c.title} (${c.files.join(", ")}). ${c.intent}`).join("\n");
  const parts = [
    `Approved spec:\n${spec}`,
    `Conventions:\n${conventions}`,
    `The chunk the user reviewed (${chunk.id}): ${chunk.title}\nIntent: ${chunk.intent}\nAs presented:\n${presented.join("")}`,
    `Later chunks not done yet:\n${later}`,
    `The user's edits, as hunks (presented → now):\n${renderHunks(hunks)}`,
    ...renderEditedFiles(editedFiles),
  ];
  if (answer !== undefined) {
    parts.push(`The user says these edits are: ${answer}. Return one ${answer} item covering every hunk.`);
  }
  if (ownAnswer !== undefined) {
    parts.push(
      `You asked the user: ${ownAnswer.question}\nThey answered in their own words:\n${ownAnswer.text}\n` +
        "Return one item covering every hunk, of the category their answer describes, and follow what they said " +
        "(a convention, a spec change, what is missing). Ask again (ambiguous) only if their answer says nothing " +
        "about what the edit is.",
    );
  }
  return parts.join("\n\n");
}

/** Each hunk, cut to `MAX_HUNK_CHARS`; once `MAX_HUNKS_TOTAL_CHARS` is spent, the rest only by their line counts. */
function renderHunks(hunks: readonly Hunk[]): string {
  let spent = 0;
  return hunks
    .map((hunk) => {
      const patch = cut(hunk.patch);
      spent += patch.length;
      return `[${hunk.id}]\n${spent <= MAX_HUNKS_TOTAL_CHARS ? patch : hunkSummary(hunk)}`;
    })
    .join("\n");
}

function hunkSummary(hunk: Hunk): string {
  const lines = hunk.patch.split("\n");
  const added = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
  const removed = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
  return `[a hunk in ${hunk.file}: ${added} lines added, ${removed} removed; not shown, the edits are too long to show in full]\n`;
}

/** The edited files in full until `MAX_EDITED_FILES_TOTAL_CHARS` is spent; after that, only their names. */
function renderEditedFiles(files: readonly EditedFile[]): string[] {
  let spent = 0;
  return files.map((file) => {
    if (file.content === undefined) return `The user deleted ${file.path}.`;
    spent += file.content.length;
    if (spent > MAX_EDITED_FILES_TOTAL_CHARS) {
      return `${file.path} is too long to show in full with the other edited files; its hunks above show the edits.`;
    }
    return `Now:\n${renderFile(file.path, file.content)}`;
  });
}

function cut(patch: string): string {
  if (patch.length <= MAX_HUNK_CHARS) return patch;
  return `${patch.slice(0, MAX_HUNK_CHARS)}\n[... hunk cut at ${MAX_HUNK_CHARS} characters]\n`;
}

/** Plain-language names of the categories, for questions and the CLI. */
export const CATEGORY_NAMES: Readonly<Record<EditCategory, Message>> = {
  partial: msg("unfinished work on this chunk"),
  bug: msg("a bug"),
  style: msg("a style preference"),
  "early-work": msg("work from a later chunk"),
  "direction-change": msg("a change of direction"),
};

/** Every category a user can answer with. */
export const EDIT_CATEGORIES: readonly EditCategory[] = EditCategorySchema.options;
