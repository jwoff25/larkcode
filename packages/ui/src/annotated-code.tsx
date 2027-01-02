import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { CodeSelection } from "@larkcode/schema";
import { Fragment, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { annotationsAtLine, type CodeNote, describeRange, type IndexedAnnotation } from "./annotations.js";
import { Markdown } from "./chat/markdown.js";
import { type RowSelection, type SelectionResult, selectionFromRows, selectionLabel } from "./code-selection.js";
import type { CodeToken } from "./highlight.js";
import { Close, Question } from "./icons.js";
import { rich } from "./rich.js";
import { TokenText } from "./token-text.js";
import type { NotesMode } from "./workspace-nav.js";
import { wrapIndent } from "./wrap-indent.js";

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
  /** Highlighted tokens of removed lines, by old line number. Removed rows without them show plain text. */
  removedTokens?: ReadonlyMap<number, CodeToken[]> | undefined;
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
  /**
   * Where the notes show: `inline` (the default) as cards in the code, each just above the first line it explains;
   * `beside` in a card next to the code, for the line hovered or pinned; `hidden` not at all (the marked lines stay
   * tinted).
   */
  notesMode?: NotesMode;
};

/** What each kind of note is called where it is shown. */
export const KIND_LABELS: Readonly<Record<CodeNote["kind"], Message>> = {
  block: msg("Note"),
  line: msg("Line note"),
  why: msg("Why"),
  warning: msg("Watch out"),
  test: msg("Unit test"),
  tested: msg("Tested"),
};

/**
 * Where each note shows in the code: before the first displayed row inside its range, by row index. Notes whose lines
 * aren't displayed (outside the diff's hunks) have no place. A row's notes come widest first, so a note about a whole
 * function reads before the notes about lines inside it.
 */
export function inlineNotePlaces(
  rows: readonly CodeRow[],
  annotations: readonly IndexedAnnotation[],
): Map<number, IndexedAnnotation[]> {
  const places = new Map<number, IndexedAnnotation[]>();
  const sorted = [...annotations].sort(
    (a, b) =>
      a.annotation.range.startLine - b.annotation.range.startLine ||
      b.annotation.range.endLine - a.annotation.range.endLine ||
      a.index - b.index,
  );
  for (const note of sorted) {
    const { startLine, endLine } = note.annotation.range;
    const at = rows.findIndex((row) => row.newLine !== undefined && row.newLine >= startLine && row.newLine <= endLine);
    if (at < 0) continue;
    places.set(at, [...(places.get(at) ?? []), note]);
  }
  return places;
}

/**
 * Code with its notes. Lines inside an annotated range are tinted in the gutter. Inline (the default), each note is a
 * card in the code just above the lines it explains. Beside, hovering or focusing a marked line shows its notes in a
 * card next to the code, and clicking pins them until clicked again; each marked line then has a button, so the notes
 * are reachable by keyboard.
 */
export function AnnotatedCode({
  file,
  rows,
  annotations,
  tokens,
  removedTokens,
  captionFor,
  actionFor,
  focusLine,
  onAsk,
  notesMode = "inline",
}: Props) {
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
  const isBeside = notesMode === "beside";
  const activeLine = isBeside ? (pinnedLine ?? hoveredLine) : undefined;
  const activeNotes = activeLine === undefined ? [] : annotationsAtLine(annotations, activeLine);
  const places = useMemo(
    () => (notesMode === "inline" ? inlineNotePlaces(rows, annotations) : new Map<number, IndexedAnnotation[]>()),
    [notesMode, rows, annotations],
  );
  const selectionBar =
    asked && onAsk ? <SelectionBar asked={asked} onAsk={onAsk} onClear={() => setSelected(undefined)} /> : null;

  return (
    <div className={`annotated-code notes-${notesMode}`}>
      {isBeside ? (
        <aside className="note-card" aria-live="polite" aria-label={t`Notes for ${file}`}>
          {selectionBar}
          {activeNotes.length === 0 ? (
            <p className="muted">
              {annotations.length === 0
                ? t`This file has no notes.`
                : t`Hover over a marked line to see its note. Click to pin it.`}
              {onAsk && !asked ? ` ${t`Select lines to ask LarkCode about them.`}` : ""}
            </p>
          ) : (
            activeNotes.map(({ index, annotation }) => {
              const caption = captionFor?.(index);
              const action = actionFor?.(index);
              return (
                <div key={index} className={`note note-${annotation.kind}`}>
                  <strong>
                    {textOf(KIND_LABELS[annotation.kind])}, {describeRange(annotation.range)}
                    {pinnedLine !== undefined ? ` ${t`(pinned)`}` : ""}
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
      ) : selectionBar ? (
        <div className="code-selection-sticky">{selectionBar}</div>
      ) : null}
      <div className="code-scroll">
        <table className="code" ref={table} onMouseUp={onAsk ? selectDragged : undefined}>
          <tbody>
            {rows.map((row, rowIndex) => {
              const notes = row.newLine === undefined ? [] : annotationsAtLine(annotations, row.newLine);
              const tint = notes[0]?.annotation;
              // Only beside the code do marked lines respond to the pointer: inline, their notes are already showing.
              const narrowest = isBeside ? tint : undefined;
              const isActive = row.newLine !== undefined && row.newLine === activeLine;
              const className = [
                `row-${row.kind}`,
                tint ? `has-note note-${tint.kind}` : "",
                isActive ? "is-active" : "",
                rowIndex >= low && rowIndex <= high ? "is-selected" : "",
              ].join(" ");
              const show = () => setHoveredLine(row.newLine);
              const togglePin = () => setPinnedLine((pinned) => (pinned === row.newLine ? undefined : row.newLine));
              const inline = places.get(rowIndex) ?? [];
              return (
                <Fragment key={row.key}>
                  {inline.map(({ index, annotation }) => (
                    <InlineNote
                      key={`note-${index}`}
                      annotation={annotation}
                      caption={captionFor?.(index)}
                      action={actionFor?.(index)}
                    />
                  ))}
                  <tr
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
                          aria-label={t`Note for line ${row.newLine}`}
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
                    <td className="code-text" style={wrapIndent(row.text)}>
                      <span className="diff-marker">{MARKERS[row.kind]}</span>
                      <TokenText text={row.text} tokens={lineTokens(row, tokens, removedTokens)} />
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** A note as a card in the code, on its own row just above the first line it explains. */
function InlineNote({
  annotation,
  caption,
  action,
}: {
  annotation: CodeNote;
  caption: string | undefined;
  action: { label: string; onClick: () => void } | undefined;
}) {
  return (
    <tr className={`note-row note-${annotation.kind}`}>
      <td className="gutter" />
      <td colSpan={3}>
        <div
          className={`inline-note note-${annotation.kind}`}
          role="note"
          aria-label={textOf(KIND_LABELS[annotation.kind])}
        >
          <p className="inline-note-head">
            <span className={`kind kind-${annotation.kind}`}>{textOf(KIND_LABELS[annotation.kind])}</span>
            <span className="inline-note-lines">{describeRange(annotation.range)}</span>
            {caption ? <span className="note-caption">{caption}</span> : null}
          </p>
          <div className="markdown note-text">
            <Markdown text={annotation.text} reflowCode />
          </div>
          {action ? (
            <button type="button" className="ghost note-action" onClick={action.onClick}>
              {action.label}
            </button>
          ) : null}
        </div>
      </td>
    </tr>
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
          <span className="code-selection-label">{rich`${capitalise(selectionLabel(asked.selection))} selected`}</span>
          <button type="button" className="primary" onClick={() => onAsk(asked.selection)}>
            <Question size={12} /> {t`Ask LarkCode`}
          </button>
        </>
      ) : (
        <span className="code-selection-label">{asked.error}</span>
      )}
      <button
        type="button"
        className="ghost code-selection-clear"
        aria-label={t`Clear the selection`}
        onClick={onClear}
      >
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

/**
 * The tokens of `row` alone. Each line is given only these: handing every line the whole file's tokens made React's
 * development build, which records changed props, go through all of them once per line.
 */
function lineTokens(
  row: CodeRow,
  tokens: readonly CodeToken[][] | undefined,
  removedTokens: ReadonlyMap<number, CodeToken[]> | undefined,
): readonly CodeToken[] | undefined {
  if (row.newLine !== undefined) return tokens?.[row.newLine - 1];
  return row.oldLine === undefined ? undefined : removedTokens?.get(row.oldLine);
}
