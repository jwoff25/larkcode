import type { Chunk } from "@larkcode/schema";
import { changedFiles } from "./changed-files.js";
import type { ExplainedFile, Explanation } from "./explain.js";
import { isGeneratedFile } from "./generated-files.js";
import type { GitHelper } from "./git.js";

/** A version of a chunk with what was said about it. */
export type ExplainedVersion = Pick<
  Chunk,
  | "appliedSha"
  | "summary"
  | "annotations"
  | "whyNotes"
  | "unitTests"
  | "filePurposes"
  | "folderPurposes"
  | "fileSummaries"
  | "next"
>;

/** The explanation of a chunk from before it was fixed, and what the fix changed since, for the explainer. */
export interface ExplanationToCorrect {
  explanation: Explanation;
  /** The fix as a diff. */
  changes: string;
  /** How files read before the chunk, by path, as the explanation had it. */
  summariesBefore: ReadonlyMap<string, string>;
}

/**
 * The explanation `chunk` was shown with, its notes moved to where their code is in the fixed `files`. A fix changes a
 * few lines, and explaining it all again took longer than many fixes. Undefined when no note's code is left.
 */
export async function explanationToCorrect(
  git: GitHelper,
  chunk: ExplainedVersion,
  { sha, files }: { sha: string; files: readonly ExplainedFile[] },
): Promise<ExplanationToCorrect | undefined> {
  const before = new Map<string, string[]>();
  for (const { path } of files) before.set(path, linesOf(await git.tryShowFile(chunk.appliedSha, path)));
  const after = new Map(files.map(({ path, content }) => [path, linesOf(content)]));
  const moved = <T extends { file: string; range: LineRange }>(note: T): T[] => {
    const range = movedRange(before.get(note.file) ?? [], after.get(note.file) ?? [], note.range);
    return range === undefined ? [] : [{ ...note, range }];
  };
  const annotations = chunk.annotations.flatMap(moved);
  if (annotations.length === 0) return undefined;
  const fix = await changedFiles(git, chunk.appliedSha, sha);
  const summaries = new Map((chunk.fileSummaries ?? []).map((entry) => [entry.file, entry]));
  return {
    explanation: {
      summary: chunk.summary,
      annotations,
      whyNotes: chunk.whyNotes,
      unitTests: (chunk.unitTests ?? []).flatMap(moved).map((test) => {
        const [covers] = test.covers.range === null ? [] : moved({ ...test.covers, range: test.covers.range });
        return { ...test, covers: covers ?? { ...test.covers, range: null } };
      }),
      filePurposes: chunk.filePurposes ?? [],
      folderPurposes: chunk.folderPurposes ?? [],
      // Without how each read before, which often holds the same sentences, so a correction can't tell them apart.
      fileSummaries: files
        .filter(({ path, content }) => content !== undefined && !isGeneratedFile(path, content))
        .map(({ path }) => ({ file: path, summary: summaries.get(path)?.summary ?? "", before: null })),
      next: chunk.next && { summary: chunk.next.summary, connectsVia: chunk.next.connectsVia },
    },
    changes: fix.map(({ patch }) => patch).join("\n"),
    summariesBefore: new Map([...summaries].flatMap(([file, { before }]) => (before === null ? [] : [[file, before]]))),
  };
}

interface LineRange {
  startLine: number;
  endLine: number;
}

/**
 * Where the lines of `range` in `before` are in `after`: the same lines, or, when some between them changed, the same
 * first and last line. The nearest one counts where there are several. Pure.
 */
export function movedRange(
  before: readonly string[],
  after: readonly string[],
  range: LineRange,
): LineRange | undefined {
  const lines = before.slice(range.startLine - 1, range.endLine);
  const [first, last] = [lines[0], lines.at(-1)];
  if (first === undefined || last === undefined) return undefined;
  const starts = after
    .flatMap((line, i) => (line === first ? [i] : []))
    .sort((a, b) => Math.abs(a - range.startLine + 1) - Math.abs(b - range.startLine + 1));
  const same = starts.find((start) => lines.every((line, i) => after[start + i] === line));
  if (same !== undefined) return { startLine: same + 1, endLine: same + lines.length };
  // A brace or an empty line is no landmark.
  const [start] = starts;
  if (start === undefined || first.trim().length < 4) return undefined;
  const [end] = after
    .flatMap((line, i) => (line === last && i >= start && i < start + lines.length * 3 ? [i] : []))
    .sort((a, b) => Math.abs(a - start - lines.length + 1) - Math.abs(b - start - lines.length + 1));
  return end === undefined ? undefined : { startLine: start + 1, endLine: end + 1 };
}

function linesOf(content: string | undefined): string[] {
  return content === undefined ? [] : content.split("\n");
}
