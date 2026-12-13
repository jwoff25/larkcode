import { chunkName, type PlanDiffEntry } from "@larkcode/schema";
import { InlineMarkdown } from "../chat/markdown.js";
import { useHarness } from "../session-context.js";

const DIFF_LABELS: Readonly<Record<PlanDiffEntry["kind"], string>> = {
  added: "Added",
  removed: "Removed",
  modified: "Changed",
  unchanged: "Unchanged",
};

/** Every chunk with its status, and the proposed plan diff after a change of direction. Feedback goes in the chat. */
export function PlanPanel() {
  const { harness } = useHarness();
  const { plan, phase, chunkId, replan } = harness;
  const proposal = phase === "REPLAN_REVIEW" ? replan?.proposal : undefined;

  return (
    <div className="panel plan">
      {plan.chunks.length === 0 ? (
        <p className="panel-empty">No plan yet. Once a spec is approved, LarkCode splits the work into chunks here.</p>
      ) : null}
      <ol className="chunk-list">
        {plan.chunks.map((chunk) => (
          <li key={chunk.id} className={chunk.id === chunkId ? "is-current" : undefined}>
            <span className={`status status-${chunk.status}`}>{chunk.status}</span>{" "}
            <strong>
              <InlineMarkdown text={chunk.title} />
            </strong>
            {chunk.boilerplate ? <span className="badge">boilerplate</span> : null}
            <div className="muted">
              {chunk.estLines} lines · {chunk.files.join(", ")}
            </div>
            <div>
              <InlineMarkdown text={chunk.intent} />
            </div>
          </li>
        ))}
      </ol>
      {phase === "PLAN_REVIEW" ? (
        <p className="panel-callout">Approve the plan, or tell LarkCode what to change in the chat.</p>
      ) : null}
      {replan && proposal ? (
        <div className="replan">
          <h2>
            Proposed changes after “<InlineMarkdown text={chunkName(plan, replan.chunkId)} />”
          </h2>
          <ul>
            {replan.reasons.map((reason) => (
              <li key={reason}>
                <InlineMarkdown text={reason} />
              </li>
            ))}
          </ul>
          <ul className="plan-diff">
            {proposal.diff.map((entry) => (
              <li key={`${entry.kind}:${entry.chunkId}`} className={`diff-${entry.kind}`}>
                <span className="badge">{DIFF_LABELS[entry.kind]}</span> <InlineMarkdown text={entry.title} />
                {entry.kind === "unchanged" ? null : (
                  <>
                    : <InlineMarkdown text={entry.reason} />
                  </>
                )}
              </li>
            ))}
          </ul>
          <p className="muted">
            Drift: {proposal.drift.chunksModified} changed, {proposal.drift.chunksAdded} added,{" "}
            {proposal.drift.chunksRemoved} removed; {proposal.drift.answerKeyLines} answer-key lines changed.
          </p>
          <p className="panel-callout">Take the new plan, keep the old one, or ask for changes in the chat.</p>
        </div>
      ) : null}
    </div>
  );
}
