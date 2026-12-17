import { type CodeSelection, describeCodeSelection } from "@larkcode/schema";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { annotationsAtLine, type CodeNote, describeRange, type IndexedAnnotation } from "./annotations.js";
import { Markdown } from "./chat/markdown.js";
import { type RowSelection, type SelectionResult, selectionFromRows } from "./code-selection.js";
import type { CodeToken } from "./highlight.js";
import { Close, Question } from "./icons.js";

/** One displayed line: a diff row or a line of the full file. Rows on the new file's side carry `newLine`. */
export interface CodeRow {
  key: string;
  kind: "added" | "removed" | "context" | "hunk" | "line";
  text: string;
  oldLine?: number;
  newLine?: number;
}

type Props = {
  file: string;
  rows: readonly CodeRow[];
  annotations: readonly IndexedAnnotation[];
  /** Highlighted tokens of the new file, by line (index 0 is line 1). Rows without tokens show plain text. */
  tokens: readonly CodeToken[][] | undefined;
  /** A short line under a note's heading, such as where it came from. */
  captionFor?: (index: number) => string | undefined;
  /** A button under a note, such as a unit test's link to the code it checks. */
  actionFor?: (index: number) => { label: string; onClick: () => void } | undefined;
  /** A line to show first: its notes are pinned and it is scrolled into view. */
  focusLine?: number;
  /**
   * Asks LarkCode about selected lines. With it, the user can select lines (drag across the code, or click a line
   * number and Shift-click another) and ask about them.
   */
  onAsk?: (selection: CodeSelection) => void;
};

/** What each kind of note is called where it is shown. */
export const KIND_LABELS: Readonly<Record<CodeNote["kind"], string>> = {
  block: "Note",
  line: "Line note",
  why: "Why",
  warning: "Watch out",
  test: "Unit test",
  tested: "Tested",
};

/**
 * Code with hover annotations. Lines inside an annotated range are marked; hovering or focusing one shows its notes,
 * and clicking pins them until clicked again. Each annotated line has a button, so the notes are reachable by
 * keyboard.
 */
export function AnnotatedCode({ file, rows, annotations, tokens, captionFor, actionFor, focusLine, onAsk }: Props) {
  const [hoveredLine, setHoveredLine] = useState<number | undefined>(undefined);
  const [pinnedLine, setPinnedLine] = useState<number | undefined>(focusLine);
  // Kept with the rows it indexes, so new rows (another view of the file, or the file read again) drop it.
  const [selected, setSelected] = useState<{ rows: readonly CodeRow[]; range: RowSelection } | undefined>(undefined);
  const table = useRef<HTMLTableElement>(null);
  const numberClass = onAsk ? "line-number is-selectable" : "line-number";
  const selection = onAsk && selected?.rows === rows ? selected.range : undefined;
  const asked = selection ? selectionFromRows(file, rows, selection) : undefined;
  const [low, high] = selection
    ? [Math.min(selection.anchor, selection.focus), Math.max(selection.anchor, selection.focus)]
    : [-1, -2];

  /** Clicking a line number selects that line; Shift-clicking another extends the selection to it. */
  const selectRow = (index: number, event: MouseEvent) => {
    event.stopPropagation();
    setSelected({ rows, range: { anchor: event.shiftKey && selection ? selection.anchor : index, focus: index } });
  };

  /** Text dragged across the code selects the lines it spans. */
  const selectDragged = () => {
    const dragged = document.getSelection();
    if (!dragged || dragged.isCollapsed) return;
    const rowOf = (node: Node | null) => {
      const element = node instanceof Element ? node : node?.parentElement;
      const row = element?.closest("tr[data-row]");
      return row && table.current?.contains(row) ? Number(row.getAttribute("data-row")) : undefined;
    };
    const anchor = rowOf(dragged.anchorNode);
    const focus = rowOf(dragged.focusNode);
    if (anchor !== undefined && focus !== undefined) setSelected({ rows, range: { anchor, focus } });
  };

  useEffect(() => {
    if (focusLine === undefined) return;
    // jsdom has no scrollIntoView.
    table.current?.querySelector(`[data-line="${focusLine}"]`)?.scrollIntoView?.({ block: "center" });
  }, [focusLine]);
  const activeLine = pinnedLine ?? hoveredLine;
  const activeNotes = activeLine === undefined ? [] : annotationsAtLine(annotations, activeLine);

  return (
    <div className="annotated-code">
      <aside className="note-card" aria-live="polite" aria-label={`Notes for ${file}`}>
        {asked && onAsk ? <SelectionBar asked={asked} onAsk={onAsk} onClear={() => setSelected(undefined)} /> : null}
        {activeNotes.length === 0 ? (
          <p className="muted">
            {annotations.length === 0
              ? "This file has no notes."
              : "Hover over a marked line to see its note. Click to pin it."}
            {onAsk && !asked ? " Select lines to ask LarkCode about them." : ""}
          </p>
        ) : (
          activeNotes.map(({ index, annotation }) => {
            const caption = captionFor?.(index);
            const action = actionFor?.(index);
            return (
              <div key={index} className={`note note-${annotation.kind}`}>
                <strong>
                  {KIND_LABELS[annotation.kind]}, {describeRange(annotation.range)}
                  {pinnedLine !== undefined ? " (pinned)" : ""}
                </strong>
                {caption ? <span className="note-caption">{caption}</span> : null}
                <div className="markdown note-text">
                  <Markdown text={annotation.text} reflowCode />
                </div>
                {action ? (
                  <button type="button" className="ghost note-action" onClick={action.onClick}>
                    {action.label}
                  </button>
                ) : null}
              </div>
            );
          })
        )}
      </aside>
      <table className="code" ref={table} onMouseUp={onAsk ? selectDragged : undefined}>
        <tbody>
          {rows.map((row, rowIndex) => {
            const notes = row.newLine === undefined ? [] : annotationsAtLine(annotations, row.newLine);
            const narrowest = notes[0]?.annotation;
            const isActive = row.newLine !== undefined && row.newLine === activeLine;
            const className = [
              `row-${row.kind}`,
              narrowest ? `has-note note-${narrowest.kind}` : "",
              isActive ? "is-active" : "",
              rowIndex >= low && rowIndex <= high ? "is-selected" : "",
            ].join(" ");
            const show = () => setHoveredLine(row.newLine);
            const togglePin = () => setPinnedLine((pinned) => (pinned === row.newLine ? undefined : row.newLine));
            return (
              <tr
                key={row.key}
                className={className}
                data-line={row.newLine}
                data-row={rowIndex}
                onMouseEnter={narrowest ? show : undefined}
                onMouseLeave={narrowest ? () => setHoveredLine(undefined) : undefined}
                onClick={narrowest ? togglePin : undefined}
              >
                <td className="gutter">
                  {narrowest && row.newLine !== undefined ? (
                    <button
                      type="button"
                      className="note-marker"
                      aria-label={`Note for line ${row.newLine}`}
                      aria-pressed={pinnedLine === row.newLine}
                      onFocus={show}
                      onBlur={() => setHoveredLine(undefined)}
                      onClick={(event) => {
                        event.stopPropagation();
                        togglePin();
                      }}
                    />
                  ) : null}
                </td>
                {/* Selecting by line number is a mouse shortcut: dragging across the code selects too. */}
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
                <td className={numberClass} onClick={onAsk ? (event) => selectRow(rowIndex, event) : undefined}>
                  {row.oldLine ?? ""}
                </td>
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
                <td className={numberClass} onClick={onAsk ? (event) => selectRow(rowIndex, event) : undefined}>
                  {row.newLine ?? ""}
                </td>
                <td className="code-text">
                  <span className="diff-marker">{MARKERS[row.kind]}</span>
                  <LineText row={row} tokens={tokens} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The selected lines, with the button that asks about them (or why they can't be asked about). */
function SelectionBar({
  asked,
  onAsk,
  onClear,
}: {
  asked: SelectionResult;
  onAsk: (selection: CodeSelection) => void;
  onClear: () => void;
}) {
  return (
    <div className="code-selection-bar">
      {asked.ok ? (
        <>
          <span className="code-selection-label">{capitalise(describeCodeSelection(asked.selection))} selected</span>
          <button type="button" className="primary" onClick={() => onAsk(asked.selection)}>
            <Question size={12} /> Ask LarkCode
          </button>
        </>
      ) : (
        <span className="code-selection-label">{asked.error}</span>
      )}
      <button type="button" className="ghost code-selection-clear" aria-label="Clear the selection" onClick={onClear}>
        <Close size={12} />
      </button>
    </div>
  );
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const MARKERS: Readonly<Record<CodeRow["kind"], string>> = {
  added: "+",
  removed: "-",
  context: " ",
  hunk: "",
  line: "",
};

function LineText({ row, tokens }: { row: CodeRow; tokens: readonly CodeToken[][] | undefined }) {
  const lineTokens = row.newLine === undefined ? undefined : tokens?.[row.newLine - 1];
  if (!lineTokens || lineTokens.map((t) => t.content).join("") !== row.text) return <>{row.text}</>;
  return (
    <>
      {lineTokens.map((token, i) => (
        <span
          // Tokens of one line never reorder, so their position is a stable key.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          key={i}
          style={{
            color: token.color,
            fontStyle: token.isItalic ? "italic" : undefined,
            fontWeight: token.isBold ? "bold" : undefined,
          }}
        >
          {token.content}
        </span>
      ))}
    </>
  );
}
