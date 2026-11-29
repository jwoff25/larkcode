import type { ChunkSource } from "@stepwise/schema";
import { describeRange } from "../annotations.js";
import { useHarness } from "../session-context.js";

const SOURCE_NOTES: Readonly<Record<ChunkSource, string | undefined>> = {
  "answer-key": undefined,
  regenerated: "Rewritten to fit your changes to the project.",
  alternative: "A different approach, since you rejected the last one.",
};

/** The chunk's explanation in full: summary, every note, the why-notes and how to check it. */
export function DescriptionPanel() {
  const { harness } = useHarness();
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
        Chunk {chunk.id}: {title}
      </h2>
      {sourceNote ? <p className="badge">{sourceNote}</p> : null}
      <p className="prose">{chunk.summary}</p>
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
                <span className={`kind kind-${annotation.kind}`}>{annotation.kind}</span> {annotation.text}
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
                <strong>{note.decision}</strong>, not {note.alternative}: {note.reason}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <h3>Verify</h3>
      <p className="prose">{chunk.verify}</p>
    </div>
  );
}
