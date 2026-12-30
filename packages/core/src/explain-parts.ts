import type { ModelProvider } from "@larkcode/providers";
import { type ExplainPromptInput, type Explanation, explainPrompt } from "./explain.js";
import { explanationWithout } from "./explain-fallback.js";
import { runRole } from "./roles.js";

// Explaining a chunk used to take longer than writing it (37% of a project's time against 30%), nearly all of it spent
// writing the answer. Its notes on lines and everything else don't need each other, so a long answer is written as two
// at the same time.

/** From how many added lines on a chunk is explained in two answers: below that the second request isn't worth it. */
export const MIN_LINES_FOR_PARTS = 120;

/**
 * Has the explainer explain a chunk, a large one in two requests at once. What a reply got wrong for good is left out
 * (see `explanationWithout`); any other failure stops both.
 * @param minLinesForParts from how many added lines on a chunk is large
 * @throws LarkCodeError when the explainer can't be reached.
 */
export async function explainWithParts(
  explainer: ModelProvider,
  input: ExplainPromptInput,
  signal: AbortSignal | undefined,
  minLinesForParts: number = MIN_LINES_FOR_PARTS,
): Promise<Explanation> {
  const { files, nextChunk, chunk } = input;
  const failed = new AbortController();
  const explain = (part?: "notes" | "overview") =>
    runRole(explainer, explainPrompt(files, nextChunk !== undefined, part), input, {
      signal: AbortSignal.any([failed.signal, ...(signal === undefined ? [] : [signal])]),
    }).then(
      ({ value }) => value,
      (err: unknown) => explanationWithout(err, { intent: chunk.intent, files }),
    );
  if (!isWorthParts(explainer, input, minLinesForParts)) return explain();
  try {
    const [overview, { annotations, whyNotes }] = await Promise.all([explain("overview"), explain("notes")]);
    return { ...overview, annotations, whyNotes };
  } catch (err) {
    failed.abort();
    throw err;
  }
}

function isWorthParts(explainer: ModelProvider, { files, correcting }: ExplainPromptInput, minLines: number): boolean {
  // A correction is short already, and a model on the user's own computer answers one request after the other.
  if (correcting !== undefined || explainer.id.startsWith("ollama:")) return false;
  const added = files.flatMap(({ patch }) => patch.split("\n").filter((line) => /^\+(?!\+\+ )/.test(line)));
  return added.length >= minLines;
}
