import type { PlanDiffEntry } from "@larkcode/schema";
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
              {chunk.id} {chunk.title}
            </strong>
            {chunk.boilerplate ? <span className="badge">boilerplate</span> : null}
            {chunk.overBudget === undefined ? null : (
              <span
                className="badge badge-warning"
                title={`LarkCode couldn't split this chunk under its ${chunk.overBudget}-line budget, so it is bigger than usual.`}
              >
                over budget
              </span>
            )}
            <div className="muted">
              {chunk.estLines} lines
              {chunk.overBudget === undefined ? null : ` (budget ${chunk.overBudget})`} · {chunk.files.join(", ")}
            </div>
            <div>{chunk.intent}</div>
          </li>
        ))}
      </ol>
      {phase === "PLAN_REVIEW" ? (
        <p className="panel-callout">Approve the plan, or tell LarkCode what to change in the chat.</p>
      ) : null}
      {replan && proposal ? (
        <div className="replan">
          <h2>Proposed changes after chunk {replan.chunkId}</h2>
          <ul>
            {replan.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <ul className="plan-diff">
            {proposal.diff.map((entry) => (
              <li key={`${entry.kind}:${entry.chunkId}`} className={`diff-${entry.kind}`}>
                <span className="badge">{DIFF_LABELS[entry.kind]}</span> {entry.chunkId} {entry.title}
                {entry.kind === "unchanged" ? null : `: ${entry.reason}`}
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
