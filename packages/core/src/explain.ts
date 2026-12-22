import {
  AnnotationSchema,
  type Config,
  FilePurposeSchema,
  FileSummarySchema,
  FolderPurposeSchema,
  isNewFile,
  type PlanChunk,
  TOP_FOLDER,
  UnitTestSchema,
  WhyNoteSchema,
} from "@larkcode/schema";
import { z } from "zod";
import type { RolePrompt } from "./roles.js";
import { writingGuide } from "./writing-guide.js";

/** What the explainer says about one file; `before` is only read for a file nothing has described yet. */
export const FileSummaryReplySchema = FileSummarySchema.extend({
  before: FileSummarySchema.shape.before.default(null),
});
export type FileSummaryReply = z.output<typeof FileSummaryReplySchema>;

/** How to write a file's summary, for every prompt that asks for one. */
export const FILE_SUMMARY_RULE =
  "- fileSummaries: for every file the chunk changed (not deleted), a short summary of the whole file as it is after " +
  "the chunk: what the file is for, then what the code inside it does. At most 5 short sentences, about 80 words; " +
  "fewer for a small file. Write it for someone who doesn't program: everyday words, surface level, no names of " +
  "functions, types, libraries or patterns, no file paths. Plain text only: no Markdown, lists or line breaks. " +
  "The user sees what differs from the file's earlier summary highlighted, so when an earlier summary is given, start " +
  "from it: keep every sentence that is still true word for word, and change, add or remove only what the chunk " +
  "changed about the file. Set before to null, except for a file listed as having no earlier summary: there, before " +
  "is the summary as it would have read before the chunk, and summary is that text updated the same way.";

/** The explainer's notes on one chunk. Core adds the code changes, the ids and the next chunk's title. */
const ExplanationShapeSchema = z.strictObject({
  summary: z.string().min(1),
  annotations: z.array(AnnotationSchema).min(1),
  whyNotes: z.array(WhyNoteSchema),
  unitTests: z.array(UnitTestSchema),
  // Defaulted, so a reply that leaves them out still explains the chunk; the tabs then show only paths.
  filePurposes: z.array(FilePurposeSchema).default([]),
  folderPurposes: z.array(FolderPurposeSchema).default([]),
  // Defaulted too: core asks again for the ones a reply leaves out (see `describeFiles`).
  fileSummaries: z.array(FileSummaryReplySchema).default([]),
  next: z.strictObject({ summary: z.string().min(1), connectsVia: z.string().min(1) }).nullable(),
});
export type Explanation = z.output<typeof ExplanationShapeSchema>;
type ExplanationInput = z.input<typeof ExplanationShapeSchema>;

/** A file the chunk changed, as it reads afterwards, with its diff. */
export interface ExplainedFile {
  path: string;
  /** Contents after the chunk; undefined when the chunk deleted the file. */
  content: string | undefined;
  patch: string;
}

/**
 * The explanation's schema for one chunk: annotations and unit tests must point at real lines of files the chunk
 * changed, file and folder purposes may only describe what the chunk touches, and `next` is null exactly when this is
 * the last chunk.
 */
export function explanationSchema(
  files: readonly ExplainedFile[],
  hasNext: boolean,
): z.ZodType<Explanation, ExplanationInput> {
  const lineCounts = new Map(
    files.flatMap((f) => (f.content === undefined ? [] : [[f.path, countLines(f.content)] as const])),
  );
  const changed = [...lineCounts.keys()];
  return ExplanationShapeSchema.superRefine((value, ctx) => {
    const flag = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const checkRange = (path: (string | number)[], file: string, range: { endLine: number }) => {
      const lines = lineCounts.get(file);
      if (lines !== undefined && range.endLine > lines) {
        flag(path, `${file} has lines 1 to ${lines}; the range must be inside that`);
      }
    };
    value.annotations.forEach((annotation, i) => {
      if (!lineCounts.has(annotation.file)) {
        flag(["annotations", i, "file"], `annotate only files this chunk changed: ${changed.join(", ")}`);
      }
      checkRange(["annotations", i, "range"], annotation.file, annotation.range);
    });
    value.unitTests.forEach((test, i) => {
      if (!lineCounts.has(test.file)) {
        flag(["unitTests", i, "file"], `list only tests in files this chunk changed: ${changed.join(", ")}`);
      }
      checkRange(["unitTests", i, "range"], test.file, test.range);
      const { covers } = test;
      if (covers.range === null) {
        if (lineCounts.has(covers.file)) {
          flag(["unitTests", i, "covers", "range"], `${covers.file} is in this chunk, so give the tested code's lines`);
        }
      } else if (!lineCounts.has(covers.file)) {
        flag(["unitTests", i, "covers", "range"], `${covers.file} isn't in this chunk, so its range must be null`);
      } else {
        checkRange(["unitTests", i, "covers", "range"], covers.file, covers.range);
      }
    });
    value.filePurposes.forEach((entry, i) => {
      if (!lineCounts.has(entry.file)) {
        flag(["filePurposes", i, "file"], `describe only files this chunk changed: ${changed.join(", ")}`);
      }
    });
    const folders = touchedFolders(files);
    value.folderPurposes.forEach((entry, i) => {
      if (!folders.includes(entry.folder)) {
        flag(["folderPurposes", i, "folder"], `describe only these folders: ${folders.join(", ")}`);
      }
    });
    if (hasNext !== (value.next !== null)) {
      flag(
        ["next"],
        hasNext ? "describe how the next chunk connects to this one" : "this is the last chunk, so next must be null",
      );
    }
  });
}

/** Input to the explainer's prompt. */
export interface ExplainPromptInput {
  spec: string;
  depth: Config["depth"];
  chunk: PlanChunk;
  /** 1-based position in the plan, and the plan's length. */
  position: { index: number; total: number };
  files: readonly ExplainedFile[];
  nextChunk: PlanChunk | undefined;
  /** The changed files' summaries from before the chunk, by path, for those that have one. */
  summariesBefore?: ReadonlyMap<string, string>;
  /** Set when the user asked for the chunk to be explained again: the explanation they already read. */
  previous?: Pick<Explanation, "summary" | "annotations" | "whyNotes">;
  /** What the user found unclear, when they said. */
  focus?: string;
}

/** The explainer's prompt for one chunk. */
export function explainPrompt(
  files: readonly ExplainedFile[],
  hasNext: boolean,
): RolePrompt<ExplainPromptInput, Explanation> {
  return {
    role: "explainer",
    name: "chunk_explanation",
    system:
      "You are the explainer in LarkCode, a coding harness that delivers code to a human in small chunks and " +
      "explains each one so they understand every line before approving it.\n\n" +
      "Explain the chunk you are given:\n" +
      "- summary: what the chunk adds and how it works, in plain prose.\n" +
      "- annotations: hover notes on line ranges of the files as they read after the chunk (line numbers are " +
      "shown). Cover every meaningful block. kind is block (what a block does), line (one tricky line), why (a " +
      "design choice) or warning (a limit of the code a caller must keep in mind, such as input it rejects). A " +
      "warning never suggests a better way to write the code or what a production version would add: the code " +
      "is already the version LarkCode chose.\n" +
      "- whyNotes: the design decisions in this chunk, each with the alternative considered and why it lost.\n" +
      "- unitTests: every unit test (or describe/test group) the chunk adds or changes, with its file and lines " +
      "and the function, method or class it checks (covers). Give covers.range when the tested code is in a file " +
      "this chunk changed, else null. Empty when the chunk has no tests.\n" +
      "- filePurposes: for every file the chunk changed (not deleted), what the file is for in the project as a " +
      'whole, in one short sentence of at most about 15 words (for example "Holds every chat room and who is in ' +
      'it."). Say what the file is responsible for, not what this chunk changes in it.\n' +
      "- folderPurposes: for every folder listed under Folders, what that part of the project does, in one short " +
      'sentence of at most about 15 words. "." is the project\'s top folder.\n' +
      `${FILE_SUMMARY_RULE}\n` +
      "- next: how the next chunk builds on this one, or null for the last chunk.\n" +
      "Explain only what the chunk's code shows; don't reveal code from later chunks.\n\n" +
      writingGuide("explanation"),
    schema: explanationSchema(files, hasNext),
    render: (input) => [{ role: "user", content: renderExplainInput(input) }],
  };
}

function renderExplainInput(input: ExplainPromptInput): string {
  const { spec, depth, chunk, position, files, nextChunk, summariesBefore, previous, focus } = input;
  const style =
    depth === "teach"
      ? "Depth: teach. The reader is learning: explain concepts, name the language features used, and be thorough."
      : "Depth: brief. The reader is experienced: short notes on intent and non-obvious choices only.";
  const parts = [
    `Approved spec:\n${spec}`,
    style,
    `Chunk ${position.index} of ${position.total} (${chunk.id}): ${chunk.title}\nIntent: ${chunk.intent}`,
    ...files.map(renderChangedFile),
    renderSummariesBefore(files, summariesBefore ?? new Map()),
    `Folders: ${touchedFolders(files).join(", ")}`,
    nextChunk === undefined
      ? "This is the last chunk."
      : `The next chunk (${nextChunk.id}): ${nextChunk.title}\nIntent: ${nextChunk.intent}`,
  ];
  if (previous) {
    parts.push(
      `The user read this explanation and asked for the chunk to be explained again, differently:\n${renderPrevious(previous)}\n\n` +
        "Write a fresh explanation from another angle: different wording, a worked example or an analogy. Don't " +
        "repeat the earlier one.",
    );
  }
  if (focus) parts.push(`What the user found unclear: ${focus}`);
  return parts.join("\n\n");
}

/** A changed file as the explainer reads it: its numbered lines after the chunk, and its diff. */
export function renderChangedFile(file: ExplainedFile): string {
  return file.content === undefined
    ? `The chunk deletes ${file.path}.\nDiff:\n${file.patch}`
    : `${file.path} after the chunk:\n${numberLines(file.content)}\n\nDiff:\n${file.patch}`;
}

/** What each changed file's summary said before the chunk, or that it is new or has none. */
export function renderSummariesBefore(files: readonly ExplainedFile[], before: ReadonlyMap<string, string>): string {
  const lines = files
    .filter((file) => file.content !== undefined)
    .map((file) => {
      if (isNewFile(file.patch)) return `- ${file.path}: new file`;
      return `- ${file.path}: ${before.get(file.path) ?? "no earlier summary, so give before as well"}`;
    });
  return `File summaries before the chunk:\n${lines.join("\n") || "(none)"}`;
}

function renderPrevious(previous: NonNullable<ExplainPromptInput["previous"]>): string {
  return [
    previous.summary,
    ...previous.annotations.map((a) => `- ${a.file} lines ${a.range.startLine}-${a.range.endLine}: ${a.text}`),
    ...previous.whyNotes.map((n) => `- Why ${n.decision}, not ${n.alternative}: ${n.reason}`),
  ].join("\n");
}

/** The folders holding the files a chunk changed and didn't delete, in order, with "." for the top folder. */
export function touchedFolders(files: readonly ExplainedFile[]): string[] {
  const folders = files
    .filter((f) => f.content !== undefined)
    .map((f) => (f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : TOP_FOLDER));
  return [...new Set(folders)];
}

/** Lines in a file as an editor numbers them: a final newline doesn't start another line. */
export function countLines(content: string): number {
  if (content === "") return 0;
  return content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
}

/** A file's lines with right-aligned line numbers, as models are shown code. */
export function numberLines(content: string): string {
  const lines = content.split("\n");
  if (content.endsWith("\n")) lines.pop();
  const width = String(lines.length).length;
  return lines.map((line, i) => `${String(i + 1).padStart(width)} | ${line}`).join("\n");
}
