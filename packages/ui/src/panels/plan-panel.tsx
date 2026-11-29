import type { PlanDiffEntry } from "@stepwise/schema";
import { useHarness, useSessionContext } from "../session-context.js";
import { TextForm } from "../text-form.js";

const DIFF_LABELS: Readonly<Record<PlanDiffEntry["kind"], string>> = {
  added: "Added",
  removed: "Removed",
  modified: "Changed",
  unchanged: "Unchanged",
};

/** Every chunk with its status, the proposed plan diff after a change of direction, and plan feedback. */
export function PlanPanel() {
  const { harness, isBusy } = useHarness();
  const { controls } = useSessionContext();
  const { plan, phase, chunkId, replan } = harness;
  const proposal = phase === "REPLAN_REVIEW" ? replan?.proposal : undefined;

  return (
    <div className="panel plan">
      {plan.chunks.length === 0 ? <p className="muted">There is no plan yet.</p> : null}
      <ol className="chunk-list">
        {plan.chunks.map((chunk) => (
          <li key={chunk.id} className={chunk.id === chunkId ? "is-current" : undefined}>
            <span className={`status status-${chunk.status}`}>{chunk.status}</span>{" "}
            <strong>
              {chunk.id} {chunk.title}
            </strong>
            {chunk.boilerplate ? <span className="badge">boilerplate</span> : null}
            <div className="muted">
              {chunk.estLines} lines · {chunk.files.join(", ")}
            </div>
            <div>{chunk.intent}</div>
          </li>
        ))}
      </ol>
      {phase === "PLAN_REVIEW" ? (
        <TextForm
          label="Ask for changes to the plan"
          submitLabel="Rewrite the plan"
          disabled={isBusy}
          onSubmit={(feedback) => void controls.run("Rewriting the plan", "session.plan", { feedback })}
        />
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
          <TextForm
            label="Ask for changes to the re-plan"
            submitLabel="Revise the re-plan"
            disabled={isBusy}
            onSubmit={(feedback) => void controls.run("Revising the re-plan", "session.replan", { feedback })}
          />
        </div>
      ) : null}
    </div>
  );
}
