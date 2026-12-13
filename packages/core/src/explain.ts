import { AnnotationSchema, type Config, type PlanChunk, WhyNoteSchema } from "@larkcode/schema";
import { z } from "zod";
import type { RolePrompt } from "./roles.js";
import { writingGuide } from "./writing-guide.js";

/** The explainer's notes on one chunk. Core adds the code changes, the ids and the next chunk's title. */
const ExplanationShapeSchema = z.strictObject({
  summary: z.string().min(1),
  annotations: z.array(AnnotationSchema).min(1),
  whyNotes: z.array(WhyNoteSchema),
  next: z.strictObject({ summary: z.string().min(1), connectsVia: z.string().min(1) }).nullable(),
});
export type Explanation = z.infer<typeof ExplanationShapeSchema>;

/** A file the chunk changed, as it reads afterwards, with its diff. */
export interface ExplainedFile {
  path: string;
  /** Contents after the chunk; undefined when the chunk deleted the file. */
  content: string | undefined;
  patch: string;
}

/**
 * The explanation's schema for one chunk: annotations must point at real lines of files the chunk changed, and
 * `next` is null exactly when this is the last chunk.
 */
export function explanationSchema(files: readonly ExplainedFile[], hasNext: boolean): z.ZodType<Explanation> {
  const lineCounts = new Map(
    files.flatMap((f) => (f.content === undefined ? [] : [[f.path, countLines(f.content)] as const])),
  );
  return ExplanationShapeSchema.superRefine((value, ctx) => {
    value.annotations.forEach((annotation, i) => {
      const lines = lineCounts.get(annotation.file);
      const { endLine } = annotation.range;
      if (lines === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["annotations", i, "file"],
          message: `annotate only files this chunk changed: ${[...lineCounts.keys()].join(", ")}`,
        });
      } else if (endLine > lines) {
        ctx.addIssue({
          code: "custom",
          path: ["annotations", i, "range"],
          message: `${annotation.file} has lines 1 to ${lines}; the range must be inside that`,
        });
      }
    });
    if (hasNext !== (value.next !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["next"],
        message: hasNext
          ? "describe how the next chunk connects to this one"
          : "this is the last chunk, so next must be null",
      });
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
      "design choice) or warning (a pitfall or limitation).\n" +
      "- whyNotes: the design decisions in this chunk, each with the alternative considered and why it lost.\n" +
      "- next: how the next chunk builds on this one, or null for the last chunk.\n" +
      "Explain only what the chunk's code shows; don't reveal code from later chunks.\n\n" +
      writingGuide("explanation"),
    schema: explanationSchema(files, hasNext),
    render: (input) => [{ role: "user", content: renderExplainInput(input) }],
  };
}

function renderExplainInput(input: ExplainPromptInput): string {
  const { spec, depth, chunk, position, files, nextChunk, previous, focus } = input;
  const style =
    depth === "teach"
      ? "Depth: teach. The reader is learning: explain concepts, name the language features used, and be thorough."
      : "Depth: brief. The reader is experienced: short notes on intent and non-obvious choices only.";
  const parts = [
    `Approved spec:\n${spec}`,
    style,
    `Chunk ${position.index} of ${position.total} (${chunk.id}): ${chunk.title}\nIntent: ${chunk.intent}`,
    ...files.map((file) =>
      file.content === undefined
        ? `The chunk deletes ${file.path}.\nDiff:\n${file.patch}`
        : `${file.path} after the chunk:\n${numberLines(file.content)}\n\nDiff:\n${file.patch}`,
    ),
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

function renderPrevious(previous: NonNullable<ExplainPromptInput["previous"]>): string {
  return [
    previous.summary,
    ...previous.annotations.map((a) => `- ${a.file} lines ${a.range.startLine}-${a.range.endLine}: ${a.text}`),
    ...previous.whyNotes.map((n) => `- Why ${n.decision}, not ${n.alternative}: ${n.reason}`),
  ].join("\n");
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
