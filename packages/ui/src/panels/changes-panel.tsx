import type { PresentedChunkView } from "@stepwise/rpc";
import { useState } from "react";
import { AnnotatedCode, type CodeRow } from "../annotated-code.js";
import { annotationsForFile } from "../annotations.js";
import { countChanges, parseDiffRows } from "../diff-rows.js";
import { guideFor } from "../phase-actions.js";
import { useHarness } from "../session-context.js";
import { useTokens } from "../use-tokens.js";

type ViewMode = "diff" | "file";

/** The chunk's code: one file at a time, as a diff or the whole file, with hover annotations. */
export function ChangesPanel() {
  const { harness } = useHarness();
  const presented = harness.presented;
  if (!presented) {
    return (
      <div className="panel">
        <p className="muted">No chunk is waiting for you. {guideFor(harness.phase).hint}</p>
      </div>
    );
  }
  // Keyed by chunk, so switching chunks resets the chosen file and view.
  return <ChunkChanges key={`${presented.chunk.id}:${presented.chunk.appliedSha}`} presented={presented} />;
}

function ChunkChanges({ presented }: { presented: PresentedChunkView }) {
  const { chunk } = presented;
  const [selectedFile, setSelectedFile] = useState(chunk.changes[0]?.file ?? "");
  const [mode, setMode] = useState<ViewMode>("diff");
  const change = chunk.changes.find((c) => c.file === selectedFile) ?? chunk.changes[0];
  const content = presented.files.find((f) => f.file === change?.file)?.content ?? null;
  const tokens = useTokens(content, change?.file ?? "");
  if (!change) return null;

  const diffRows = parseDiffRows(change.patch);
  const { added, removed } = countChanges(diffRows);
  const rows: CodeRow[] =
    mode === "diff" || content === null
      ? diffRows.map((row, i) => ({ key: `d${i}`, ...row }))
      : content
          .replace(/\n$/, "")
          .split("\n")
          .map((text, i) => ({ key: `f${i}`, kind: "line", text, newLine: i + 1 }));

  return (
    <div className="panel changes">
      <div className="toolbar">
        {chunk.changes.length > 1 ? (
          <span className="badge" title="This chunk changes more than one file">
            {chunk.changes.length} files
          </span>
        ) : null}
        <div role="tablist" aria-label="Files in this chunk">
          {chunk.changes.map(({ file }) => (
            <button
              key={file}
              type="button"
              role="tab"
              aria-selected={file === change.file}
              onClick={() => setSelectedFile(file)}
            >
              {file}
            </button>
          ))}
        </div>
        <span className="muted">
          +{added} −{removed}
        </span>
        <fieldset className="segmented">
          <legend className="visually-hidden">Show</legend>
          <button type="button" aria-pressed={mode === "diff"} onClick={() => setMode("diff")}>
            Diff
          </button>
          <button
            type="button"
            aria-pressed={mode === "file"}
            disabled={content === null}
            onClick={() => setMode("file")}
          >
            Full file
          </button>
        </fieldset>
      </div>
      <AnnotatedCode
        file={change.file}
        rows={rows}
        annotations={annotationsForFile(chunk.annotations, change.file)}
        tokens={tokens}
      />
    </div>
  );
}
