import { t } from "@larkcode/i18n";
import { type CodeSelection, isTerminalSelection, MAX_CODE_SELECTION_CHARS } from "@larkcode/schema";
import type { CodeRow } from "./annotated-code.js";

/** Selected rows of a code view, by index into its rows; `anchor` is where the selection started. */
export interface RowSelection {
  anchor: number;
  focus: number;
}

/** What the user selected, ready to ask about, or why it can't be asked about. */
export type SelectionResult = { ok: true; selection: CodeSelection } | { ok: false; error: string };

const DIFF_MARKERS: Readonly<Record<"added" | "removed" | "context", string>> = {
  added: "+",
  removed: "-",
  context: " ",
};

/**
 * The code in rows `anchor` to `focus` of `file` (either way round), as a selection to ask LarkCode about. Diff rows
 * keep their `+`, `-` or space marker and hunk headers are left out. Lines are numbered in the file as it is now, or,
 * when only removed lines are selected, as it was. Undefined when the rows hold no code (only hunk headers).
 */
export function selectionFromRows(
  file: string,
  rows: readonly CodeRow[],
  { anchor, focus }: RowSelection,
): SelectionResult | undefined {
  const picked = rows.slice(Math.min(anchor, focus), Math.max(anchor, focus) + 1).filter((r) => r.kind !== "hunk");
  if (picked.length === 0) return undefined;
  const isFile = picked.every((r) => r.kind === "line");
  const newLines = picked.flatMap((r) => (r.newLine === undefined ? [] : [r.newLine]));
  const lines = newLines.length > 0 ? newLines : picked.flatMap((r) => (r.oldLine === undefined ? [] : [r.oldLine]));
  const first = lines[0];
  const last = lines.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const text = picked.map((r) =>
    r.kind === "line" || r.kind === "hunk" ? r.text : `${DIFF_MARKERS[r.kind]}${r.text}`,
  );
  const joined = text.join("\n");
  if (joined.trim() === "") return { ok: false, error: t`Those lines are empty. Select some code to ask about.` };
  if (joined.length > MAX_CODE_SELECTION_CHARS) {
    return {
      ok: false,
      error: t`That's ${joined.length.toLocaleString("en-US")} characters of code. Select at most ${MAX_CODE_SELECTION_CHARS.toLocaleString("en-US")} to ask about.`,
    };
  }
  return {
    ok: true,
    selection: {
      file,
      range: { startLine: Math.min(first, last), endLine: Math.max(first, last) },
      view: isFile ? "file" : "diff",
      text: joined,
    },
  };
}

/** What the user selected, in a few words: "lines 3–9 of src/app.ts". */
export function selectionLabel(selection: CodeSelection): string {
  if (isTerminalSelection(selection)) return t`output from terminal ${selection.terminal}`;
  const { startLine, endLine } = selection.range;
  return startLine === endLine
    ? t`line ${startLine} of ${selection.file}`
    : t`lines ${startLine}–${endLine} of ${selection.file}`;
}
