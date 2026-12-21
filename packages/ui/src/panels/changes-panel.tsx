import type { PresentedChunkView } from "@larkcode/rpc";
import { fileKind } from "@larkcode/schema";
import { useEffect, useMemo, useState } from "react";
import { AnnotatedCode, type CodeRow } from "../annotated-code.js";
import { annotationsForFile, unitTestNotes } from "../annotations.js";
import { countChanges, parseDiffRows } from "../diff-rows.js";
import { groupChangedFiles } from "../file-groups.js";
import { FILE_KIND_LABELS, fileKindClass } from "../file-kinds.js";
import { guideFor } from "../phase-actions.js";
import { useHarness, useSessionContext } from "../session-context.js";
import { useRemovedTokens, useTokens } from "../use-tokens.js";
import { useWorkspaceNav } from "../workspace-nav.js";
import { ChunkDetails, ChunkIntro } from "./chunk-explanation.js";
import { NotesToggle } from "./notes-toggle.js";

type ViewMode = "diff" | "file";

/**
 * The chunk you're on, read top to bottom: its title and summary, its code (one file at a time, as a diff or the whole
 * file) with the notes in it, then why it was done this way and how to check it. File tabs are tinted by what the file
 * is for and grouped by the folder they affect, and unit tests link to the code they check.
 */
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
  const { askAboutCode } = useSessionContext();
  const { notesMode } = useWorkspaceNav();
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  useStickyMetrics(panel, header);
  const [selectedFile, setSelectedFile] = useState(chunk.changes[0]?.file ?? "");
  const [focusLine, setFocusLine] = useState<number | undefined>(undefined);
  const [mode, setMode] = useState<ViewMode>("diff");
  const testLinks = useMemo(() => unitTestNotes(chunk.unitTests ?? []), [chunk.unitTests]);
  const notes = useMemo(() => [...chunk.annotations, ...testLinks.map((t) => t.note)], [chunk.annotations, testLinks]);
  const filesWithTests = new Set((chunk.unitTests ?? []).map((t) => t.file));
  const groups = useMemo(
    () =>
      groupChangedFiles(
        chunk.changes.map((c) => c.file),
        chunk.unitTests,
      ),
    [chunk.changes, chunk.unitTests],
  );
  const change = chunk.changes.find((c) => c.file === selectedFile) ?? chunk.changes[0];
  const content = presented.files.find((f) => f.file === change?.file)?.content ?? null;
  const tokens = useTokens(content, change?.file ?? "");
  const diffRows = useMemo(() => parseDiffRows(change?.patch ?? ""), [change?.patch]);
  const removedTokens = useRemovedTokens(diffRows, change?.file ?? "");
  // Memoised: the code view keeps a selection of lines for as long as its rows stay the same.
  const rows: CodeRow[] = useMemo(
    () =>
      mode === "diff" || content === null
        ? diffRows.map((row, i) => ({ key: `d${i}`, ...row }))
        : content
            .replace(/\n$/, "")
            .split("\n")
            .map((text, i) => ({ key: `f${i}`, kind: "line", text, newLine: i + 1 })),
    [mode, content, diffRows],
  );
  if (!change) return null;

  const select = (file: string, line?: number) => {
    setSelectedFile(file);
    setFocusLine(line);
  };
  const actionFor = (index: number) => {
    const link = testLinks[index - chunk.annotations.length]?.link;
    if (!link || !chunk.changes.some((c) => c.file === link.file)) return undefined;
    return { label: link.label, onClick: () => select(link.file, link.line) };
  };

  const { added, removed } = countChanges(diffRows);

  return (
    <div className="panel changes" ref={setPanel}>
      <ChunkIntro presented={presented} />
      {/* The header sticks to the top while the code scrolls beneath it, so the file tabs and toggles stay in reach. */}
      <div className="toolbar changes-header" ref={setHeader}>
        {chunk.changes.length > 1 ? (
          <span className="badge" title="This chunk changes more than one file">
            {chunk.changes.length} files
          </span>
        ) : null}
        {/* Files are grouped by the folder they affect, named once per group; tests sit with the code they check. */}
        <div role="tablist" aria-label="Files in this chunk" className="file-groups">
          {groups.map((group) => (
            <div key={group.folder} className="file-group">
              {groups.length > 1 || group.folder ? (
                <span
                  className="file-group-label"
                  title={group.folder ? `${group.folder}/` : "The project's top folder"}
                >
                  {group.label ? `${group.label}/` : "top level"}
                </span>
              ) : null}
              {group.files.map(({ path, name, from }) => (
                <button
                  key={path}
                  type="button"
                  role="tab"
                  className={`file-tab ${fileKindClass(path)}`}
                  title={`${path}\n${FILE_KIND_LABELS[fileKind(path)]}${from ? `, kept in ${from}/` : ""}`}
                  aria-label={filesWithTests.has(path) ? `${path}, unit tests` : path}
                  aria-selected={path === change.file}
                  onClick={() => select(path)}
                >
                  {name}
                  {filesWithTests.has(path) ? <span className="unit-test-tag">unit tests</span> : null}
                </button>
              ))}
            </div>
          ))}
        </div>
        <span className="muted">
          +{added} −{removed}
        </span>
        <NotesToggle />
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
      <div className="changes-code" data-testid="changes-code">
        <AnnotatedCode
          // A new file or a followed link starts afresh, with the linked line pinned.
          key={`${change.file}:${focusLine ?? ""}`}
          file={change.file}
          rows={rows}
          annotations={annotationsForFile(notes, change.file)}
          tokens={tokens}
          removedTokens={mode === "diff" ? removedTokens : undefined}
          actionFor={actionFor}
          focusLine={focusLine}
          onAsk={askAboutCode}
          notesMode={notesMode}
        />
      </div>
      <ChunkDetails presented={presented} />
    </div>
  );
}

/**
 * Tells the stylesheet where things are in the Changes tab, so the notes beside the code stick just under the sticky header
 * (never behind it) and always fit in the part of the panel that shows: the header's height, the panel's, where the code
 * starts and how far the panel is scrolled (`--changes-header-height`, `--changes-view-height`, `--changes-code-top`,
 * `--changes-scroll`). The header's height changes with the window (its tabs and toggles wrap), so it's measured.
 */
function useStickyMetrics(panel: HTMLDivElement | null, header: HTMLDivElement | null): void {
  useEffect(() => {
    if (!panel || !header) return;
    const code = panel.querySelector<HTMLElement>(".changes-code");
    const scrolled = () => panel.style.setProperty("--changes-scroll", `${panel.scrollTop}px`);
    const measure = () => {
      panel.style.setProperty("--changes-header-height", `${header.offsetHeight}px`);
      panel.style.setProperty("--changes-view-height", `${panel.clientHeight}px`);
      const codeTop = code ? code.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop : 0;
      panel.style.setProperty("--changes-code-top", `${Math.round(codeTop)}px`);
      scrolled();
    };
    measure();
    panel.addEventListener("scroll", scrolled, { passive: true });
    // jsdom (tests) has a do-nothing ResizeObserver; the measurement above still runs.
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    observer.observe(header);
    if (code) observer.observe(code);
    return () => {
      panel.removeEventListener("scroll", scrolled);
      observer.disconnect();
    };
  }, [panel, header]);
}
