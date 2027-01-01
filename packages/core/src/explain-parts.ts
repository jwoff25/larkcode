import { setTimeout as sleep } from "node:timers/promises";
import type { ModelProvider } from "@larkcode/providers";
import {
  type ExplainedFile,
  type ExplainPromptInput,
  type Explanation,
  type ExplanationPart,
  explainPrompt,
} from "./explain.js";
import { explanationWithout } from "./explain-fallback.js";
import { runRole } from "./roles.js";

// Explaining a chunk used to take longer than writing it (37% of a project's time against 30%), nearly all of it spent
// writing the answer. Its notes on lines are two thirds of that, and neither the notes on different files nor
// everything else need each other, so a long answer is written as several at the same time.

/** From how many added lines on a chunk is explained in several answers: below that more requests aren't worth it. */
export const MIN_LINES_FOR_PARTS = 120;

/** About how many added lines one answer's notes are for, and how many answers the notes are split into at most. */
const LINES_PER_NOTES = 120;
const MAX_NOTES_PARTS = 3;

/**
 * How long the notes wait after the rest is asked for, in milliseconds. All the requests start with the same files and
 * design, and a provider's prompt cache only has those once it has read the first. The notes are shorter to write, so
 * the explanation isn't ready any later: on 27 chunks they took about half as long as the rest.
 */
const NOTES_WAIT_MS = 5_000;

/**
 * Has the explainer explain a chunk, a large one in several requests at once. What a reply got wrong for good is left
 * out (see `explanationWithout`); any other failure stops them all.
 * @param options.minLinesForParts from how many added lines on a chunk is large
 * @param options.notesWaitMs how long its notes wait for the prompt cache
 * @throws LarkCodeError when the explainer can't be reached.
 */
export async function explainWithParts(
  explainer: ModelProvider,
  input: ExplainPromptInput,
  signal: AbortSignal | undefined,
  { minLinesForParts = MIN_LINES_FOR_PARTS, notesWaitMs = NOTES_WAIT_MS } = {},
): Promise<Explanation> {
  const { files, nextChunk, chunk } = input;
  const failed = new AbortController();
  const stop = AbortSignal.any([failed.signal, ...(signal === undefined ? [] : [signal])]);
  const explain = (part?: ExplanationPart) =>
    runRole(explainer, explainPrompt(files, nextChunk !== undefined, part), input, { signal: stop }).then(
      ({ value }) => value,
      (err: unknown) => explanationWithout(err, { intent: chunk.intent, files }),
    );
  if (!isWorthParts(explainer, input, minLinesForParts)) return explain();
  // Notes a reply gives on another one's files would be there twice.
  const notesOn = async (paths: readonly string[]) => {
    await sleep(notesWaitMs, undefined, { signal: stop });
    return (await explain({ notesOn: paths })).annotations.filter(({ file }) => paths.includes(file));
  };
  try {
    const [overview, ...notes] = await Promise.all([explain("overview"), ...splitForNotes(files).map(notesOn)]);
    const order = files.map(({ path }) => path);
    const annotations = notes.flat().toSorted((a, b) => order.indexOf(a.file) - order.indexOf(b.file));
    return { ...overview, annotations };
  } catch (err) {
    failed.abort();
    throw err;
  }
}

function isWorthParts(explainer: ModelProvider, { files, correcting }: ExplainPromptInput, minLines: number): boolean {
  // A correction is short already, and a model on the user's own computer answers one request after the other.
  if (correcting !== undefined || explainer.id.startsWith("ollama:")) return false;
  return countAddedLines(files) >= minLines;
}

/** How many lines a chunk adds to its files. */
export function countAddedLines(files: readonly ExplainedFile[]): number {
  return files.flatMap(({ patch }) => patch.split("\n").filter((line) => /^\+(?!\+\+ )/.test(line))).length;
}

/** The paths of the files that can have notes, in groups with about as many added lines each. */
function splitForNotes(files: readonly ExplainedFile[]): string[][] {
  const sized = files
    .filter(({ content }) => content !== undefined)
    .map((file) => ({ path: file.path, lines: countAddedLines([file]) }))
    .toSorted((a, b) => b.lines - a.lines);
  const wanted = Math.ceil(countAddedLines(files) / LINES_PER_NOTES);
  const count = Math.min(MAX_NOTES_PARTS, sized.length, Math.max(1, wanted));
  const groups = Array.from({ length: count }, () => ({ paths: [] as string[], lines: 0 }));
  for (const { path, lines } of sized) {
    const smallest = groups.reduce((least, group) => (group.lines < least.lines ? group : least));
    smallest.paths.push(path);
    smallest.lines += lines;
  }
  return groups.map(({ paths }) => paths);
}
