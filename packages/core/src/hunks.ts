import type { Hunk } from "@larkcode/schema";

/** One file's unified diff, as `git diff` prints it for that file alone. */
export interface FileDiff {
  file: string;
  patch: string;
}

/**
 * Splits per-file diffs into hunks numbered `h1`, `h2`, ... in order. Each hunk keeps its file's diff header, so it
 * reads as a diff on its own. A file diff without `@@` hunks (a binary file, or a mode change) is one hunk.
 */
export function splitHunks(diffs: readonly FileDiff[]): Hunk[] {
  const pieces = diffs.flatMap(({ file, patch }) => splitFileDiff(patch).map((piece) => ({ file, patch: piece })));
  return pieces.map((piece, i) => ({ id: `h${i + 1}`, ...piece }));
}

function splitFileDiff(patch: string): string[] {
  const lines = patch.endsWith("\n") ? patch.slice(0, -1).split("\n") : patch.split("\n");
  const firstHunk = lines.findIndex((line) => line.startsWith("@@"));
  if (firstHunk === -1) return [`${lines.join("\n")}\n`];
  const header = lines.slice(0, firstHunk);
  const hunks: string[][] = [];
  for (const line of lines.slice(firstHunk)) {
    const current = hunks.at(-1);
    if (line.startsWith("@@") || current === undefined) hunks.push([line]);
    else current.push(line);
  }
  return hunks.map((hunk) => `${[...header, ...hunk].join("\n")}\n`);
}
