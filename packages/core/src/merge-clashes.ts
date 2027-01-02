import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import type { PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { trackActivity } from "./activity.js";
import { LarkCodeError } from "./errors.js";
import { MERGE_MARK_SIZE } from "./git.js";
import { type RolePrompt, runRole } from "./roles.js";

/** More places than this and the two versions have grown too far apart to put together piece by piece. */
const MAX_CLASHES = 20;
/** Lines around a clash that the model sees. */
const CONTEXT_LINES = 12;

/** A place in a file where the fix and the next chunk changed the same lines. */
interface Clash {
  path: string;
  before: string;
  /** The lines as they were before either change, after the fix, and in the next chunk. */
  original: string;
  fixed: string;
  next: string;
  after: string;
}

/** A merged file (see `GitHelper.mergeWithClashes`) in pieces: text both versions agree on, and clashes. */
type Piece = string | Omit<Clash, "path" | "before" | "after">;

const MergedClashesSchema = z.strictObject({
  clashes: z.array(z.strictObject({ number: z.int().positive(), lines: z.string() })),
});

interface ClashInput {
  chunk: PlanChunk;
  /** What the user asked to have fixed in the chunk before it. */
  fix: string;
  clashes: readonly Clash[];
}

const MERGE_CLASHES_PROMPT: RolePrompt<ClashInput, z.output<typeof MergedClashesSchema>> = {
  role: "chunker",
  name: "merge_clashes",
  system:
    "You are the chunker in LarkCode, a coding harness that delivers a planned implementation in small chunks. The next " +
    "chunk was already written when the user had the chunk before it fixed, and in some places both changed the same " +
    "lines. For each of those places, write the lines that keep what both did:\n" +
    "- Both changes stay: the fix still fixes, and the next chunk still does everything it did. Where both added " +
    "something of their own, such as two tests, keep both, whole.\n" +
    "- `lines` replaces exactly the lines shown for that place, with the same indentation. Never repeat the lines " +
    "before or after it, and leave no merge marks.\n" +
    "- Mind what the pieces open and close: the lines before, yours and the lines after must read as one correct file.\n" +
    "- Answer every place once, by its number, and change nothing else.",
  schema: MergedClashesSchema,
  render: ({ chunk, fix, clashes }) => [
    {
      role: "user",
      content: [
        `The next chunk: ${chunk.title}\nIntent: ${chunk.intent}`,
        `The fix the user asked for: ${fix}`,
        ...clashes.map((clash, i) =>
          [
            `Place ${i + 1}, in ${clash.path}`,
            block("before", clash.before),
            block("original", clash.original),
            block("with_the_fix", clash.fixed),
            block("in_the_next_chunk", clash.next),
            block("after", clash.after),
          ].join("\n"),
        ),
      ].join("\n\n"),
    },
  ],
};

const block = (name: string, text: string) => `<${name}>\n${text}</${name}>`;

/**
 * `files`, merged with their clashes marked, with each clash settled by the model. Undefined when there are too many or
 * the model's answer doesn't cover them.
 */
export async function settleClashes(
  chunker: ModelProvider,
  files: readonly { path: string; content: string }[],
  { signal, ...about }: { chunk: PlanChunk; fix: string; signal?: AbortSignal },
): Promise<Map<string, string> | undefined> {
  const split = files.map(({ path, content }) => ({ path, pieces: piecesOf(content) }));
  const clashes = split.flatMap(({ path, pieces }) =>
    pieces.flatMap((piece, i): Clash[] =>
      typeof piece === "string"
        ? []
        : [
            {
              path,
              ...piece,
              before: lastLines(pieceText(pieces[i - 1])),
              after: firstLines(pieceText(pieces[i + 1])),
            },
          ],
    ),
  );
  if (clashes.length > MAX_CLASHES) return undefined;
  const settled = await trackActivity(t`Fitting the next chunk to the fix`, () =>
    ask(chunker, { ...about, clashes }, signal),
  );
  if (settled === undefined) return undefined;
  let number = 0;
  const merged = new Map<string, string>();
  for (const { path, pieces } of split) {
    const text: string[] = [];
    for (const piece of pieces) {
      if (typeof piece === "string") text.push(piece);
      else {
        number += 1;
        const lines = settled.get(number);
        if (lines === undefined || linesOf(lines).some((line) => markOf(line) !== undefined)) return undefined;
        text.push(lines === "" || lines.endsWith("\n") ? lines : `${lines}\n`);
      }
    }
    merged.set(path, text.join(""));
  }
  return merged;
}

async function ask(
  chunker: ModelProvider,
  input: ClashInput,
  signal: AbortSignal | undefined,
): Promise<Map<number, string> | undefined> {
  try {
    const { value } = await runRole(chunker, MERGE_CLASHES_PROMPT, input, { signal });
    return new Map(value.clashes.map(({ number, lines }) => [number, lines]));
  } catch (err) {
    // The chunk can still be written afresh.
    if (signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    return undefined;
  }
}

function piecesOf(content: string): Piece[] {
  const pieces: Piece[] = [];
  let agreed = "";
  let clash: { fixed: string; original: string; next: string } | undefined;
  let side: "fixed" | "original" | "next" = "fixed";
  for (const line of content.split(/(?<=\n)/)) {
    const mark = markOf(line);
    if (clash === undefined) {
      if (mark !== "<") agreed += line;
      else {
        pieces.push(agreed);
        agreed = "";
        clash = { fixed: "", original: "", next: "" };
        side = "fixed";
      }
    } else if (mark === "|") side = "original";
    else if (mark === "=") side = "next";
    else if (mark === ">") {
      pieces.push(clash);
      clash = undefined;
    } else clash[side] += line;
  }
  pieces.push(agreed);
  return pieces;
}

/** Which of git's merge marks `line` is, if any. */
function markOf(line: string): string | undefined {
  const mark = line[0];
  if (mark === undefined || !"<|=>".includes(mark)) return undefined;
  return line.startsWith(mark.repeat(MERGE_MARK_SIZE)) ? mark : undefined;
}

function pieceText(piece: Piece | undefined): string {
  return typeof piece === "string" ? piece : "";
}

const linesOf = (text: string) => text.split(/(?<=\n)/);
const lastLines = (text: string) => linesOf(text).slice(-CONTEXT_LINES).join("");
const firstLines = (text: string) => linesOf(text).slice(0, CONTEXT_LINES).join("");
