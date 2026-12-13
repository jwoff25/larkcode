import { InlineMarkdown, Markdown } from "../chat/markdown.js";
import { useHarness } from "../session-context.js";

/** What comes after the current chunk, and where the session is in the plan. */
export function NextPanel() {
  const { harness } = useHarness();
  const { plan, presented, chunkId } = harness;
  const total = plan.chunks.length;
  const index = plan.chunks.findIndex((c) => c.id === chunkId);
  const approved = plan.chunks.filter((c) => c.status === "approved" || c.status === "skipped").length;
  return (
    <div className="panel next">
      {total > 0 ? (
        <p className="position">
          {index >= 0 ? `Chunk ${index + 1} of ${total}` : `${total} chunks`} · {approved} done
        </p>
      ) : (
        <p className="muted">There is no plan yet.</p>
      )}
      {presented?.chunk.next ? (
        <>
          <h2>
            After this: <InlineMarkdown text={presented.chunk.next.title} />
          </h2>
          <div className="markdown">
            <Markdown text={presented.chunk.next.summary} />
          </div>
          <p>
            <strong>Connects via:</strong> {presented.chunk.next.connectsVia}
          </p>
        </>
      ) : presented ? (
        <p>This is the last chunk.</p>
      ) : null}
    </div>
  );
}
