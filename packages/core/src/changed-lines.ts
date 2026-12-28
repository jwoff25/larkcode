/** A file a chunk changed, with its diff. */
export interface ChangedFile {
  path: string;
  /** Contents after the chunk. */
  content: string;
  patch: string;
}

/** What a unified diff of one file says, by the line numbers after the change. */
interface LineChanges {
  added: ReadonlySet<number>;
  /** The lines taken out, by the number of the line that now stands where they were. */
  removed: ReadonlyMap<number, readonly string[]>;
}

/** Reads a one-file unified diff; undefined for one with no lines in it, such as a binary file's. */
function lineChanges(patch: string): LineChanges | undefined {
  const added = new Set<number>();
  const removed = new Map<number, string[]>();
  let next: number | undefined;
  for (const line of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      // A hunk that leaves nothing names the line before it.
      next = Number(header[1]) + (header[2] === "0" ? 1 : 0);
      continue;
    }
    if (next === undefined) continue;
    if (line.startsWith("+")) added.add(next++);
    else if (line.startsWith("-")) removed.set(next, [...(removed.get(next) ?? []), line.slice(1)]);
    else if (line.startsWith(" ")) next += 1;
  }
  return next === undefined ? undefined : { added, removed };
}

/** What the marks in `markChanges` mean, for the text above the file. */
export const CHANGE_MARKS = "lines starting with + are new or changed, and lines starting with - were taken out";

/**
 * A changed file as models read it: whole, once, with the chunk's changes marked in it (see `CHANGE_MARKS`), so its
 * diff isn't sent as well. `numbered` adds the line numbers after the change. Undefined when the diff can't be read.
 * Pure.
 */
export function markChanges(
  { content, patch }: Pick<ChangedFile, "content" | "patch">,
  numbered: boolean,
): string | undefined {
  const changes = lineChanges(patch);
  if (changes === undefined) return undefined;
  const lines = content.split("\n");
  if (content.endsWith("\n")) lines.pop();
  const width = numbered ? String(lines.length).length : 0;
  const row = (mark: string, text: string, number?: number) =>
    numbered ? `${mark}${String(number ?? "").padStart(width)} | ${text}` : `${mark} ${text}`;
  const rows = lines.flatMap((text, i) => [
    ...(changes.removed.get(i + 1) ?? []).map((old) => row("-", old)),
    row(changes.added.has(i + 1) ? "+" : " ", text, i + 1),
  ]);
  const atEnd = (changes.removed.get(lines.length + 1) ?? []).map((old) => row("-", old));
  return [...rows, ...atEnd].join("\n");
}

/** The lines a diff adds, with the unchanged ones right around them. */
export function linesAround(patch: string): string {
  const lines = patch.split("\n");
  const start = lines.findIndex((line) => line.startsWith("@@"));
  if (start === -1) return "";
  return lines
    .slice(start)
    .filter((line) => line.startsWith("+") || line.startsWith(" "))
    .map((line) => line.slice(1))
    .join("\n");
}
