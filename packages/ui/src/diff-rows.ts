/** One row of a unified diff as the Changes tab shows it. Line numbers are 1-based; absent on the side a row isn't on. */
export type DiffRow =
  | { kind: "hunk"; text: string }
  | { kind: "context"; text: string; oldLine: number; newLine: number }
  | { kind: "added"; text: string; newLine: number }
  | { kind: "removed"; text: string; oldLine: number };

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Parses one file's unified diff (as `git diff` writes it) into rows with old and new line numbers. File headers
 * (`diff --git`, `index`, `---`, `+++`) are dropped; "\ No newline at end of file" markers are skipped.
 */
export function parseDiffRows(patch: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let isInHunk = false;
  for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
    const header = HUNK_HEADER.exec(line);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      isInHunk = true;
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (!isInHunk || line.startsWith("\\")) continue;
    const marker = line[0];
    const text = line.slice(1);
    if (marker === "+") rows.push({ kind: "added", text, newLine: newLine++ });
    else if (marker === "-") rows.push({ kind: "removed", text, oldLine: oldLine++ });
    else if (marker === " ") rows.push({ kind: "context", text, oldLine: oldLine++, newLine: newLine++ });
  }
  return rows;
}

/** The new-file line number of a row, or undefined for rows that aren't in the new file. */
export function newLineOf(row: DiffRow): number | undefined {
  return row.kind === "context" || row.kind === "added" ? row.newLine : undefined;
}

/** How many lines the diff adds and removes. */
export function countChanges(rows: readonly DiffRow[]): { added: number; removed: number } {
  return {
    added: rows.filter((row) => row.kind === "added").length,
    removed: rows.filter((row) => row.kind === "removed").length,
  };
}

/**
 * The old file's side of a diff, the context and removed rows in order, as one text to highlight, with the old line
 * number of each of its lines. Empty when nothing is removed, since then the new file's colours cover every row.
 */
export function oldSideOf(rows: readonly DiffRow[]): { text: string; lines: number[] } {
  if (!rows.some((row) => row.kind === "removed")) return { text: "", lines: [] };
  const side = rows.filter((row) => row.kind === "context" || row.kind === "removed");
  return { text: side.map((row) => row.text).join("\n"), lines: side.map((row) => row.oldLine) };
}
