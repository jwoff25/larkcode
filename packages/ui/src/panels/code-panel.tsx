import { t, textOf } from "@larkcode/i18n";
import type { BrowsableFileView, BrowsedFileView } from "@larkcode/rpc";
import { fileKind, isNewFile, type MarginNote, type Plan } from "@larkcode/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnnotatedCode, type CodeRow } from "../annotated-code.js";
import { FILE_KIND_LABELS, fileKindClass } from "../file-kinds.js";
import { ChevronDown, ChevronRight, FileIcon, Folder } from "../icons.js";
import { NewFileTag } from "../new-file-tag.js";
import { rich } from "../rich.js";
import { useHarness, useSessionContext } from "../session-context.js";
import type { SessionControls } from "../use-session.js";
import { useTokens } from "../use-tokens.js";
import { useWorkspaceNav } from "../workspace-nav.js";
import { FileSummaryCard } from "./file-summary.js";
import { NotesToggle } from "./notes-toggle.js";

/** Files longer than this are shown without syntax highlighting. */
export const MAX_HIGHLIGHT_CHARS = 200_000;

/** A folder or file in the tree, folders first, each level sorted by name. */
export interface TreeNode {
  name: string;
  /** The full project path; for a folder, its path without a trailing slash. */
  path: string;
  /** Undefined for a file. */
  children?: TreeNode[];
  /** Margin notes on the file, or in the folder's files. */
  noteCount: number;
}

/** The files as a folder tree. */
export function buildTree(files: readonly BrowsableFileView[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", children: [], noteCount: 0 };
  for (const file of files) {
    const parts = file.path.split("/");
    let node = root;
    node.noteCount += file.noteCount;
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join("/");
      const isFile = i === parts.length - 1;
      let child = node.children?.find((c) => c.name === name && (c.children === undefined) === isFile);
      if (!child) {
        child = isFile ? { name, path, noteCount: 0 } : { name, path, children: [], noteCount: 0 };
        node.children?.push(child);
      }
      child.noteCount += file.noteCount;
      node = child;
    });
  }
  const sort = (nodes: TreeNode[]): TreeNode[] =>
    nodes
      .map((n) => (n.children ? { ...n, children: sort(n.children) } : n))
      .sort(
        (a, b) => Number(b.children !== undefined) - Number(a.children !== undefined) || a.name.localeCompare(b.name),
      );
  return sort(root.children ?? []);
}

/** Where each note came from, for its caption: the chunk's title while the plan still has it. */
function noteSource(note: MarginNote, plan: Pick<Plan, "chunks">): string {
  if (note.source !== "chunk") return t`From explain mode`;
  const title = note.chunkId === undefined ? undefined : plan.chunks.find((c) => c.id === note.chunkId)?.title;
  return title === undefined ? t`From an earlier chunk` : t`From “${title}”`;
}

/**
 * The code browser: every project file with syntax highlighting, and the margin notes saved on it (approved chunks'
 * explanations and explain mode's answers), for as long as the code they explain is unchanged. It reads the project
 * afresh after every action, and on Refresh for edits made outside the app. Files the chunk on show creates are tagged.
 */
export function CodePanel() {
  const { harness } = useHarness();
  const { controls } = useSessionContext();
  const read = useRef(controls.read);
  read.current = controls.read;
  const [files, setFiles] = useState<BrowsableFileView[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [onlyNoted, setOnlyNoted] = useState(false);
  const [reloads, setReloads] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new view (after any action) or Refresh re-reads the files.
  useEffect(() => {
    let isCurrent = true;
    read.current("session.listFiles", {}).then(
      (listed) => {
        if (!isCurrent) return;
        setFiles(listed);
        setError(undefined);
        setSelected((current) =>
          current !== undefined && listed.some((f) => f.path === current)
            ? current
            : listed.find((f) => f.noteCount > 0)?.path,
        );
      },
      (err: unknown) => {
        if (isCurrent) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [harness, reloads]);

  const shown = useMemo(() => (files ?? []).filter((f) => !onlyNoted || f.noteCount > 0), [files, onlyNoted]);
  const tree = useMemo(() => buildTree(shown), [shown]);
  const newFiles = useMemo(
    () => new Set((harness.presented?.chunk.changes ?? []).filter((c) => isNewFile(c.patch)).map((c) => c.file)),
    [harness.presented],
  );
  const noteTotal = (files ?? []).reduce((sum, f) => sum + f.noteCount, 0);

  return (
    <div className="panel code-browser">
      <nav className="code-tree" aria-label={t`Project files`}>
        <div className="code-tree-toolbar">
          <span className="muted">{marginNotes(noteTotal)}</span>
          <button type="button" className="ghost" onClick={() => setReloads((n) => n + 1)}>{t`Refresh`}</button>
        </div>
        <label className="code-tree-filter">
          <input type="checkbox" checked={onlyNoted} onChange={(event) => setOnlyNoted(event.target.checked)} />
          {t`Only files with notes`}
        </label>
        {error ? <p className="panel-error">{error}</p> : null}
        {files === undefined && !error ? <p className="muted">{t`Reading the project…`}</p> : null}
        {files !== undefined && shown.length === 0 ? (
          <p className="muted">{onlyNoted ? t`No file has margin notes yet.` : t`The project has no files yet.`}</p>
        ) : null}
        <ul className="code-tree-list">
          {tree.map((node) => (
            <TreeItem
              key={node.path}
              node={node}
              newFiles={newFiles}
              selected={selected}
              onSelect={setSelected}
              depth={0}
            />
          ))}
        </ul>
      </nav>
      <div className="code-file">
        {selected ? (
          <FileView key={selected} path={selected} read={read} reloads={reloads} view={harness} />
        ) : (
          <div className="panel-empty">
            <p>{t`Pick a file to read it.`}</p>
            <p className="muted">{t`Explanations stay beside the code here after a chunk is approved, and explain mode adds more. A note disappears when the code it explains changes.`}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function TreeItem({
  node,
  newFiles,
  selected,
  onSelect,
  depth,
}: {
  node: TreeNode;
  /** The files the chunk on show creates. */
  newFiles: ReadonlySet<string>;
  selected: string | undefined;
  onSelect: (path: string) => void;
  depth: number;
}) {
  const [isOpen, setOpen] = useState(true);
  const indent = { paddingLeft: `${8 + depth * 14}px` };
  const count = node.noteCount > 0 ? <span className="note-count">{node.noteCount}</span> : null;
  if (!node.children) {
    return (
      <li>
        <button
          type="button"
          className={`code-tree-row ${fileKindClass(node.path)}${node.path === selected ? " is-selected" : ""}`}
          style={indent}
          title={`${node.path} (${textOf(FILE_KIND_LABELS[fileKind(node.path)])})`}
          aria-current={node.path === selected ? "true" : undefined}
          onClick={() => onSelect(node.path)}
        >
          <FileIcon size={13} />
          <span className="code-tree-name">{node.name}</span>
          {newFiles.has(node.path) ? <NewFileTag /> : null}
          {count}
        </button>
      </li>
    );
  }
  return (
    <li>
      <button
        type="button"
        className="code-tree-row is-folder"
        style={indent}
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        {isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <Folder size={13} />
        <span className="code-tree-name">{node.name}</span>
        {count}
      </button>
      {isOpen ? (
        <ul>
          {node.children.map((child) => (
            <TreeItem
              key={child.path}
              node={child}
              newFiles={newFiles}
              selected={selected}
              onSelect={onSelect}
              depth={depth + 1}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function FileView({
  path,
  read,
  reloads,
  view,
}: {
  path: string;
  read: { current: SessionControls["read"] };
  /** Counts Refresh clicks; each one reads the file again. */
  reloads: number;
  /** The session view: a new one (after any action) reads the file again. */
  view: unknown;
}) {
  const { harness } = useHarness();
  const { askAboutCode } = useSessionContext();
  const { notesMode } = useWorkspaceNav();
  const [file, setFile] = useState<BrowsedFileView | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read after any action (a new view) or on Refresh.
  useEffect(() => {
    let isCurrent = true;
    read.current("session.readFile", { path }).then(
      (browsed) => {
        if (!isCurrent) return;
        setFile(browsed);
        setError(undefined);
      },
      (err: unknown) => {
        if (isCurrent) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [path, reloads, view]);

  const content = file?.content ?? null;
  // Highlighting runs on the renderer's main thread, so very large files are shown as plain text.
  const tokens = useTokens(content !== null && content.length <= MAX_HIGHLIGHT_CHARS ? content : null, path);
  const rows: CodeRow[] = useMemo(
    () =>
      content === null
        ? []
        : content
            .replace(/\n$/, "")
            .split("\n")
            .map((text, i) => ({ key: `f${i}`, kind: "line", text, newLine: i + 1 })),
    [content],
  );

  if (error) return <p className="panel-error">{error}</p>;
  if (!file) return <p className="muted">{rich`Opening ${path}…`}</p>;
  const notes = file.notes;
  return (
    <>
      <div className="toolbar code-file-header">
        <strong className={`code-file-path ${fileKindClass(path)}`}>{path}</strong>
        <span className="muted">{notes.length === 0 ? t`No margin notes` : marginNotes(notes.length)}</span>
        {notes.length > 0 ? <NotesToggle /> : null}
      </div>
      {file.summary ? (
        <FileSummaryCard
          file={path}
          summary={file.summary.text}
          note={file.summary.isCurrent ? undefined : t`The file has changed since this was written`}
        />
      ) : null}
      {content === null ? (
        <p className="muted">{t`This file is binary or too large to show.`}</p>
      ) : (
        <AnnotatedCode
          file={path}
          rows={rows}
          annotations={notes.map((note, index) => ({ index, annotation: note }))}
          tokens={tokens}
          captionFor={(index) => {
            const note = notes[index];
            return note ? noteSource(note, harness.plan) : undefined;
          }}
          onAsk={askAboutCode}
          notesMode={notesMode}
        />
      )}
    </>
  );
}

function marginNotes(count: number): string {
  return count === 1 ? t`1 margin note` : t`${count} margin notes`;
}
