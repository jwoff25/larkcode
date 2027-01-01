import {
  AnnotationSchema,
  type Config,
  FilePurposeSchema,
  FileSummarySchema,
  FolderPurposeSchema,
  isNewFile,
  type LineRangeSchema,
  type PlanChunk,
  TOP_FOLDER,
  type UnitTest,
  UnitTestSchema,
  WhyNoteSchema,
} from "@larkcode/schema";
import { z } from "zod";
import { CHANGE_MARKS, markChanges } from "./changed-lines.js";
import { withoutMocks } from "./design-code.js";
import type { ExplanationToCorrect } from "./explain-fix.js";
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

const NOTHING_ELSE = { unitTests: [], filePurposes: [], folderPurposes: [], fileSummaries: [], next: null };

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
type LineRange = z.infer<typeof LineRangeSchema>;

/**
 * What a request asks for when a large chunk's explanation is written in parts (see `explainWithParts`): the notes on
 * the lines of some of its files, or everything else.
 */
export type ExplanationPart = "overview" | { notesOn: readonly string[] };

const NotesSchema = ExplanationShapeSchema.pick({ annotations: true }).transform(
  (value): Explanation => ({ ...value, ...NOTHING_ELSE, whyNotes: [], summary: "" }),
);
const OverviewSchema = ExplanationShapeSchema.omit({ annotations: true }).transform(
  (value): Explanation => ({ ...value, annotations: [] }),
);

function partNote(part: ExplanationPart): string {
  return part === "overview"
    ? "Answer with everything but annotations. Someone else writes those at this moment, for the same code."
    : `Answer with annotations only, and only for ${part.notesOn.join(", ")}. Someone else writes the notes on the ` +
        "other files and the rest of the explanation at this moment, so each note has to make sense on its own.";
}

/** A file the chunk changed, as it reads afterwards, with its diff. */
export interface ExplainedFile {
  path: string;
  /** Contents after the chunk; undefined when the chunk deleted the file. */
  content: string | undefined;
  patch: string;
}

/** The changed files a chunk's notes can point into, by path, each with its text and line count. */
type NotedFiles = ReadonlyMap<string, { content: string; lines: number }>;

/**
 * Fixes the slips in an explanation that have one obvious fix, so they don't cost another model call: a range that
 * runs past the end of its file stops there, notes on files or folders the chunk didn't change are dropped (unless that
 * leaves no annotation), tested code outside the chunk loses its lines and tested code inside it without lines gets
 * the ones its name is on, if any, and the last chunk has no `next`. Pure.
 */
function tidyExplanation(
  value: Explanation,
  files: NotedFiles,
  folders: readonly string[],
  hasNext: boolean,
): Explanation {
  const clamped = <T extends { file: string; range: LineRange }>(note: T): T[] => {
    const lines = files.get(note.file)?.lines ?? 0;
    if (note.range.startLine > lines) return [];
    return [{ ...note, range: { ...note.range, endLine: Math.min(note.range.endLine, lines) } }];
  };
  const annotations = value.annotations.flatMap(clamped);
  return {
    ...value,
    annotations: annotations.length > 0 ? annotations : value.annotations,
    unitTests: value.unitTests.flatMap(clamped).map((test) => ({ ...test, covers: tidyCovers(test.covers, files) })),
    filePurposes: value.filePurposes.filter((entry) => files.has(entry.file)),
    folderPurposes: value.folderPurposes.filter((entry) => folders.includes(entry.folder)),
    next: hasNext ? value.next : null,
  };
}

function tidyCovers(covers: UnitTest["covers"], files: NotedFiles): UnitTest["covers"] {
  const file = files.get(covers.file);
  if (!file) return { ...covers, range: null };
  if (covers.range !== null && covers.range.startLine <= file.lines) {
    return { ...covers, range: { ...covers.range, endLine: Math.min(covers.range.endLine, file.lines) } };
  }
  const line = lineNaming(covers.name, file.content);
  return { ...covers, range: line === undefined ? covers.range : { startLine: line, endLine: line } };
}

/** The line that declares `name` in `content`, or else the first that mentions it; undefined when none does. */
function lineNaming(name: string, content: string): number | undefined {
  // "Store.save()" is declared as "save".
  const identifier = name.match(/[\p{L}\p{N}_$]+/gu)?.at(-1);
  if (identifier === undefined) return undefined;
  const lines = content.split("\n");
  const escaped = identifier.replaceAll("$", "\\$");
  const mention = new RegExp(`(?<![\\p{L}\\p{N}_$])${escaped}(?![\\p{L}\\p{N}_$])`, "u");
  const declaration = new RegExp(
    `\\b(?:function\\*?|class|const|let|var|def|fn|func|fun|interface|type|struct|enum|trait)\\s+${escaped}(?![\\p{L}\\p{N}_$])`,
    "u",
  );
  const declared = lines.findIndex((line) => declaration.test(line));
  const index = declared === -1 ? lines.findIndex((line) => mention.test(line)) : declared;
  return index === -1 ? undefined : index + 1;
}

function notedFiles(files: readonly ExplainedFile[]): NotedFiles {
  return new Map(
    files.flatMap(({ path, content }) =>
      content === undefined ? [] : [[path, { content, lines: countLines(content) }] as const],
    ),
  );
}

/** `value` with what doesn't fit the chunk's `files` put right or left out, even when no annotation is left. */
export function tidyFor(files: readonly ExplainedFile[], value: Explanation): Explanation {
  const noted = notedFiles(files);
  const tidied = tidyExplanation(value, noted, touchedFolders(files), true);
  const fits = ({ file, range }: { file: string; range: LineRange }) => range.endLine <= (noted.get(file)?.lines ?? 0);
  return { ...tidied, annotations: tidied.annotations.filter(fits) };
}

/**
 * The explanation's schema for one chunk: annotations and unit tests must point at real lines of files the chunk
 * changed, file and folder purposes may only describe what the chunk touches, and `next` is null exactly when this is
 * the last chunk. What `tidyExplanation` can put right by itself never fails it.
 */
export function explanationSchema(
  files: readonly ExplainedFile[],
  hasNext: boolean,
): z.ZodType<Explanation, ExplanationInput> {
  return checkedExplanation(ExplanationShapeSchema, files, hasNext);
}

function checkedExplanation<TInput>(
  shape: z.ZodType<Explanation, TInput>,
  files: readonly ExplainedFile[],
  hasNext: boolean,
): z.ZodType<Explanation, TInput> {
  const noted = notedFiles(files);
  const lineCounts = new Map([...noted].map(([path, { lines }]) => [path, lines]));
  const folders = touchedFolders(files);
  const changed = [...lineCounts.keys()];
  return shape
    .transform((value) => tidyExplanation(value, noted, folders, hasNext))
    .superRefine((value, ctx) => {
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
      value.unitTests.forEach(({ covers }, i) => {
        if (covers.range !== null) checkRange(["unitTests", i, "covers", "range"], covers.file, covers.range);
      });
      if (hasNext && value.next === null) flag(["next"], "describe how the next chunk connects to this one");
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
  /** Set when the chunk was only fixed since it was explained, for the user or by its reviews: that explanation is corrected, not written again. */
  correcting?: ExplanationToCorrect;
}

/** The explainer's prompt for one chunk, or for one `part` of its explanation. */
export function explainPrompt(
  files: readonly ExplainedFile[],
  hasNext: boolean,
  part?: ExplanationPart,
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
      "this chunk changed, else null. List tests only, not their helpers or fixtures. Empty when the chunk has no tests.\n" +
      "- filePurposes: for every file the chunk changed (not deleted), what the file is for in the project as a " +
      'whole, in one short sentence of at most about 15 words (for example "Holds every chat room and who is in ' +
      'it."). Say what the file is responsible for, not what this chunk changes in it.\n' +
      "- folderPurposes: for every folder listed under Folders, what that part of the project does, in one short " +
      'sentence of at most about 15 words. "." is the project\'s top folder.\n' +
      `${FILE_SUMMARY_RULE}\n` +
      "- next: how the next chunk builds on this one, or null for the last chunk.\n" +
      "Explain only what the chunk's code shows; don't reveal code from later chunks.\n\n" +
      writingGuide("explanation"),
    schema:
      part === undefined
        ? explanationSchema(files, hasNext)
        : checkedExplanation<unknown>(
            part === "overview" ? OverviewSchema : NotesSchema,
            files,
            hasNext && part === "overview",
          ),
    draftOf: ({ correcting }) => correcting?.explanation,
    render: (input) => {
      const content = renderExplainInput(input);
      if (part === undefined) return [{ role: "user", content }];
      // The parts are asked for with the same text before their own note, which the prompt cache covers.
      return [{ role: "user", content: `${content}\n\n${partNote(part)}`, stablePrefixLength: content.length }];
    },
  };
}

function renderExplainInput(input: ExplainPromptInput): string {
  const { spec, depth, chunk, position, files, nextChunk, summariesBefore, previous, focus, correcting } = input;
  const style =
    depth === "teach"
      ? "Depth: teach. The reader is learning: explain concepts, name the language features used, and be thorough."
      : "Depth: brief. The reader is experienced: short notes on intent and non-obvious choices only.";
  const parts = [
    // The code is already written, so the mocks it was written from would only add to the prompt.
    `Approved spec:\n${withoutMocks(spec).spec}`,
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
  if (correcting) {
    parts.push(
      "You explained this chunk, a fix was made to it, and the chunk above is what the user gets, with the fix in it. Your " +
        `explanation from before the fix:\n${renderNumbered(correcting.explanation)}\n\nWhat the fix changed:\n` +
        `${correcting.changes}\n\nCorrect the explanation where the fix makes it wrong or leaves something out: notes on ` +
        "changed code, new tests, summaries of the changed files. The summary and the why notes describe the code as it " +
        "is now: change what they say about a way of doing it that the fix replaced. A file with an empty summary is " +
        "new, so write one. The line numbers have been moved already. Keep everything else as it is.",
    );
  }
  if (focus) parts.push(`What the user found unclear: ${focus}`);
  return parts.join("\n\n");
}

/** `explanation` with each entry of its lists after its own path, so that a correction names the right one. */
function renderNumbered(explanation: Explanation): string {
  return Object.entries(explanation)
    .flatMap(([key, value]) =>
      Array.isArray(value) && value.length > 0
        ? value.map((entry, i) => `/${key}/${i}: ${JSON.stringify(entry)}`)
        : [`/${key}: ${JSON.stringify(value)}`],
    )
    .join("\n");
}

/** A changed file as the explainer reads it: its numbered lines after the chunk, with what the chunk changed marked. */
export function renderChangedFile({ path, content, patch }: ExplainedFile): string {
  if (content === undefined) return `The chunk deletes ${path}.\nDiff:\n${patch}`;
  if (isNewFile(patch)) return `${path}, a new file:\n${numberLines(content)}`;
  const marked = markChanges({ content, patch }, true);
  return marked === undefined
    ? `${path} after the chunk:\n${numberLines(content)}\n\nDiff:\n${patch}`
    : `${path} after the chunk (${CHANGE_MARKS}, so they have no number):\n${marked}`;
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
