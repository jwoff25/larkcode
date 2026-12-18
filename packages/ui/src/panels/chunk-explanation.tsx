import type { PresentedChunkView } from "@larkcode/rpc";
import { type ChunkSource, chunkName } from "@larkcode/schema";
import { InlineMarkdown, Markdown, RichText } from "../chat/markdown.js";
import { useHarness, useSessionContext } from "../session-context.js";
import { TextForm } from "../text-form.js";

const SOURCE_NOTES: Readonly<Record<ChunkSource, string | undefined>> = {
  "answer-key": undefined,
  generated: undefined,
  regenerated: "Rewritten to fit your changes to the project.",
  alternative: "A different approach, since you rejected the last one.",
};

/** The top of the Changes tab: where the chunk sits in the plan, its title and what it does, before its code. */
export function ChunkIntro({ presented }: { presented: PresentedChunkView }) {
  const { harness } = useHarness();
  const { chunk } = presented;
  const sourceNote = SOURCE_NOTES[chunk.source];
  return (
    <header className="doc-head chunk-intro">
      <p className="doc-eyebrow">
        Chunk {presented.position} of {presented.total}
      </p>
      <h2>
        <InlineMarkdown text={chunkName(harness.plan, chunk.id)} />
      </h2>
      {sourceNote ? <p className="badge doc-source">{sourceNote}</p> : null}
      <div className="markdown doc-summary">
        <Markdown text={chunk.summary} reflowCode />
      </div>
    </header>
  );
}

/** The bottom of the Changes tab, after its code: the why-notes, how to check it, and asking for another explanation. */
export function ChunkDetails({ presented }: { presented: PresentedChunkView }) {
  const { harness, isBusy } = useHarness();
  const { controls } = useSessionContext();
  const { chunk } = presented;
  return (
    <div className="chunk-details">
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
