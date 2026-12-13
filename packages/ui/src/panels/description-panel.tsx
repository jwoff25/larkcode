import type { ChunkSource } from "@larkcode/schema";
import { describeRange } from "../annotations.js";
import { InlineMarkdown, Markdown } from "../chat/markdown.js";
import { useHarness, useSessionContext } from "../session-context.js";
import { TextForm } from "../text-form.js";

const SOURCE_NOTES: Readonly<Record<ChunkSource, string | undefined>> = {
  "answer-key": undefined,
  regenerated: "Rewritten to fit your changes to the project.",
  alternative: "A different approach, since you rejected the last one.",
};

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
  const title = harness.plan.chunks.find((c) => c.id === chunk.id)?.title ?? `Chunk ${chunk.id}`;
  const sourceNote = SOURCE_NOTES[chunk.source];
  return (
    <div className="panel description">
      <h2>
        Chunk {chunk.id}: <InlineMarkdown text={title} />
      </h2>
      {sourceNote ? <p className="badge">{sourceNote}</p> : null}
      <div className="markdown">
        <Markdown text={chunk.summary} />
      </div>
      {chunk.annotations.length > 0 ? (
        <>
          <h3>Notes</h3>
          <ul>
            {chunk.annotations.map((annotation) => (
              <li
                key={`${annotation.file}:${annotation.range.startLine}-${annotation.range.endLine}:${annotation.kind}:${annotation.text}`}
              >
                <code>
                  {annotation.file}, {describeRange(annotation.range)}
                </code>{" "}
                <span className={`kind kind-${annotation.kind}`}>{annotation.kind}</span>{" "}
                <InlineMarkdown text={annotation.text} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {chunk.whyNotes.length > 0 ? (
        <>
          <h3>Why</h3>
          <ul>
            {chunk.whyNotes.map((note) => (
              <li key={note.decision}>
                <strong>
                  <InlineMarkdown text={note.decision} />
                </strong>
                , not <InlineMarkdown text={note.alternative} />: <InlineMarkdown text={note.reason} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <h3>Verify</h3>
      <div className="markdown">
        <Markdown text={chunk.verify} />
      </div>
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
