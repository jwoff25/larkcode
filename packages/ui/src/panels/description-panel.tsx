import { type Chunk, type ChunkSource, chunkName } from "@larkcode/schema";
import { KIND_LABELS } from "../annotated-code.js";
import { describeRange } from "../annotations.js";
import { InlineMarkdown, Markdown, RichText } from "../chat/markdown.js";
import { useHarness, useSessionContext } from "../session-context.js";
import { TextForm } from "../text-form.js";

const SOURCE_NOTES: Readonly<Record<ChunkSource, string | undefined>> = {
  "answer-key": undefined,
  generated: undefined,
  regenerated: "Rewritten to fit your changes to the project.",
  alternative: "A different approach, since you rejected the last one.",
};

type Annotation = Chunk["annotations"][number];

/** The chunk's explanation in full: summary, every note, the why-notes and how to check it. */
export function DescriptionPanel() {
  const { harness, isBusy } = useHarness();
  const { controls } = useSessionContext();
  const presented = harness.presented;
  if (!presented) {
    return (
      <div className="panel">
        <p className="muted">The explanation of the current chunk appears here.</p>
      </div>
    );
  }
  const { chunk } = presented;
  const title = chunkName(harness.plan, chunk.id);
  const sourceNote = SOURCE_NOTES[chunk.source];
  return (
    <div className="panel description doc">
      <header className="doc-head">
        <p className="doc-eyebrow">
          Chunk {presented.position} of {presented.total}
        </p>
        <h2>
          <InlineMarkdown text={title} />
        </h2>
        {sourceNote ? <p className="badge doc-source">{sourceNote}</p> : null}
      </header>
      <div className="markdown doc-summary">
        <Markdown text={chunk.summary} reflowCode />
      </div>
      {chunk.annotations.length > 0 ? (
        <section className="doc-section" aria-label="Notes">
          <h3>Notes</h3>
          {byFile(chunk.annotations).map(([file, annotations]) => (
            <div key={file} className="note-group">
              <p className="note-file">
                <code>{file}</code>
              </p>
              <ul className="note-list">
                {annotations.map((annotation) => (
                  <li
                    key={`${annotation.range.startLine}-${annotation.range.endLine}:${annotation.kind}:${annotation.text}`}
                    className={`note-item note-${annotation.kind}`}
                  >
                    <p className="note-meta">
                      <span className="note-lines">{describeRange(annotation.range)}</span>
                      <span className={`kind kind-${annotation.kind}`}>{KIND_LABELS[annotation.kind]}</span>
                    </p>
                    <div className="markdown note-body">
                      <Markdown text={annotation.text} reflowCode />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}
      {chunk.whyNotes.length > 0 ? (
        <section className="doc-section" aria-label="Why">
          <h3>Why</h3>
          <ul className="why-list">
            {chunk.whyNotes.map((note) => (
              <li key={note.decision} className="why-card">
                <div className="why-decision">
                  <RichText text={note.decision} />
                </div>
                <div className="why-alternative">
                  <span className="why-label">Instead of</span> <RichText text={note.alternative} />
                </div>
                <div className="markdown why-reason">
                  <Markdown text={note.reason} reflowCode />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="doc-section" aria-label="Verify">
        <h3>Verify</h3>
        <div className="markdown verify-box">
          <Markdown text={chunk.verify} reflowCode />
        </div>
      </section>
      {harness.phase === "QUIZ" || harness.phase === "VERIFY" || harness.phase === "AWAIT_DECISION" ? (
        <TextForm
          label="Something unclear? Say what, and LarkCode explains the chunk again another way."
          submitLabel="Explain it differently"
          placeholder="For example: why reduce starts from 0"
          disabled={isBusy}
          onSubmit={(focus) => void controls.run("Explaining the chunk again", "session.reexplain", { focus })}
        />
      ) : null}
    </div>
  );
}

/** The notes grouped by file, files in the order they first appear and each file's notes by line. */
function byFile(annotations: readonly Annotation[]): Array<[string, Annotation[]]> {
  const groups = new Map<string, Annotation[]>();
  for (const annotation of annotations) {
    const group = groups.get(annotation.file) ?? [];
    group.push(annotation);
    groups.set(annotation.file, group);
  }
  return [...groups].map(([file, notes]) => [
    file,
    [...notes].sort((a, b) => a.range.startLine - b.range.startLine || b.range.endLine - a.range.endLine),
  ]);
}
