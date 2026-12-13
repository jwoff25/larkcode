import type { Annotation } from "@larkcode/schema";
import { useState } from "react";
import { annotationsAtLine, describeRange, type IndexedAnnotation } from "./annotations.js";
import { Markdown } from "./chat/markdown.js";
import type { CodeToken } from "./highlight.js";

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
};

const KIND_LABELS: Readonly<Record<Annotation["kind"], string>> = {
  block: "Note",
  line: "Line note",
  why: "Why",
  warning: "Watch out",
};

/**
 * Code with hover annotations. Lines inside an annotated range are marked; hovering or focusing one shows its notes,
 * and clicking pins them until clicked again. Each annotated line has a button, so the notes are reachable by
 * keyboard.
 */
export function AnnotatedCode({ file, rows, annotations, tokens, captionFor }: Props) {
  const [hoveredLine, setHoveredLine] = useState<number | undefined>(undefined);
  const [pinnedLine, setPinnedLine] = useState<number | undefined>(undefined);
  const activeLine = pinnedLine ?? hoveredLine;
  const activeNotes = activeLine === undefined ? [] : annotationsAtLine(annotations, activeLine);

  return (
    <div className="annotated-code">
      <aside className="note-card" aria-live="polite" aria-label={`Notes for ${file}`}>
        {activeNotes.length === 0 ? (
          <p className="muted">
            {annotations.length === 0
              ? "This file has no notes."
              : "Hover over a marked line to see its note. Click to pin it."}
          </p>
        ) : (
          activeNotes.map(({ index, annotation }) => {
            const caption = captionFor?.(index);
            return (
              <div key={index} className={`note note-${annotation.kind}`}>
                <strong>
                  {KIND_LABELS[annotation.kind]}, {describeRange(annotation.range)}
                  {pinnedLine !== undefined ? " (pinned)" : ""}
                </strong>
                {caption ? <span className="note-caption">{caption}</span> : null}
                <div className="markdown note-text">
                  <Markdown text={annotation.text} />
                </div>
              </div>
            );
          })
        )}
      </aside>
      <table className="code">
        <tbody>
          {rows.map((row) => {
            const notes = row.newLine === undefined ? [] : annotationsAtLine(annotations, row.newLine);
            const narrowest = notes[0]?.annotation;
            const isActive = row.newLine !== undefined && row.newLine === activeLine;
            const className = [
              `row-${row.kind}`,
              narrowest ? `has-note note-${narrowest.kind}` : "",
              isActive ? "is-active" : "",
            ].join(" ");
            const show = () => setHoveredLine(row.newLine);
            const togglePin = () => setPinnedLine((pinned) => (pinned === row.newLine ? undefined : row.newLine));
            return (
              <tr
                key={row.key}
                className={className}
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
                <td className="line-number">{row.oldLine ?? ""}</td>
                <td className="line-number">{row.newLine ?? ""}</td>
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
