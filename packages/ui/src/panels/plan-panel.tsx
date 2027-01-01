import type { HarnessView } from "@larkcode/rpc";
import { chunkName, type PlanDiffEntry } from "@larkcode/schema";
import { BigRequestList } from "../big-requests.js";
import { InlineMarkdown, Markdown } from "../chat/markdown.js";
import { HelpTip, LLD_HELP } from "../help-tip.js";
import { useHarness, useSessionContext } from "../session-context.js";
import { useWorkspaceNav } from "../workspace-nav.js";
import { SpecPanel } from "./spec-panel.js";

const DIFF_LABELS: Readonly<Record<PlanDiffEntry["kind"], string>> = {
  added: "Added",
  removed: "Removed",
  modified: "Changed",
  unchanged: "Unchanged",
};

/**
 * The plan in one place: the High Level Design and the Low Level Design, one at a time, with a switch between them.
 * The panel follows the session (the HLD while it's written and reviewed, then the LLD) until the user switches.
 */
export function PlanPanel() {
  const { planView, setPlanView } = useWorkspaceNav();
  return (
    <div className="plan-tab">
      <div className="toolbar plan-switch">
        <fieldset className="segmented">
          <legend className="visually-hidden">Show</legend>
          <button type="button" aria-pressed={planView === "hld"} onClick={() => setPlanView("hld")}>
            HLD
          </button>
          <button type="button" aria-pressed={planView === "lld"} onClick={() => setPlanView("lld")}>
            LLD
          </button>
        </fieldset>
        <span className="muted">{planView === "hld" ? "High Level Design" : "Low Level Design and its chunks"}</span>
      </div>
      <section className="plan-view" aria-label={planView === "hld" ? "HLD" : "LLD"}>
        <BigRequestList />
        {planView === "hld" ? <SpecPanel /> : <LldView />}
      </section>
    </div>
  );
}

/**
 * The Low Level Design, every chunk with its status, and the proposed plan diff after a change of direction. Feedback
 * goes in the chat.
 */
function LldView() {
  const { harness, isBusy } = useHarness();
  const { controls } = useSessionContext();
  const { plan, phase, chunkId, replan, lld } = harness;
  const canGoBackTo = goBackTargets(harness);
  const proposal = phase === "REPLAN_REVIEW" ? replan?.proposal : undefined;

  return (
    <div className="panel plan">
      {plan.chunks.length === 0 ? (
        <p className="panel-empty">
          No LLD yet. Once the HLD is approved, LarkCode writes the Low Level Design here and splits the work into
          chunks.
        </p>
      ) : null}
      {lld ? (
        <details className="lld" open={phase === "PLAN_REVIEW"}>
          <summary>
            Low Level Design <HelpTip label="What is the Low Level Design?" text={LLD_HELP} />
          </summary>
          <div className="markdown">
            <Markdown text={lld} />
          </div>
        </details>
      ) : null}
      {lld && plan.chunks.length > 0 ? <h3>Chunks</h3> : null}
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
            {canGoBackTo.has(chunk.id) ? (
              <button
                type="button"
                className="ghost chunk-go-back"
                disabled={isBusy || harness.chatMode === "explain"}
                title="Undo the chunks after this one and continue from here"
                onClick={() =>
                  void controls.run(`Go back to "${chunk.title}"`, "session.goToChunk", { chunkId: chunk.id })
                }
              >
                Continue from here
              </button>
            ) : null}
          </li>
        ))}
      </ol>
      {harness.waitingFixes.map(({ id, title, place, asksPlace, isPlanned }) => (
        <p key={id} className="muted">
          {isPlanned ? "A fix you asked for" : "Planning a fix you asked for"}
          {asksPlace ? " (say in the chat whether it comes next or last)" : `, to come ${place ?? "last"}`}:{" "}
          <InlineMarkdown text={title} />
        </p>
      ))}
      {phase === "PLAN_REVIEW" ? (
        <p className="panel-callout">Approve the LLD, or tell LarkCode what to change in the chat.</p>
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
          <p className="panel-callout">Take the new LLD, keep the old one, or ask for changes in the chat.</p>
        </div>
      ) : null}
    </div>
  );
}

/** Phases in which a chunk is being delivered, so an earlier one can be reopened. */
const DELIVERY_PHASES: ReadonlySet<string> = new Set([
  "GENERATE_CHUNK",
  "ALTERNATIVE",
  "PRESENT",
  "QUIZ",
  "VERIFY",
  "AWAIT_DECISION",
  "RECONCILE",
  "REPLAN",
  "REPLAN_REVIEW",
  "DONE",
]);

/**
 * The chunks the user can go back to and continue from: ones already shown before the current chunk (any shown one at
 * DONE).
 */
export function goBackTargets(harness: Pick<HarnessView, "phase" | "plan" | "chunkId">): Set<string> {
  if (!DELIVERY_PHASES.has(harness.phase)) return new Set();
  const current =
    harness.phase === "DONE"
      ? harness.plan.chunks.length
      : harness.plan.chunks.findIndex((c) => c.id === harness.chunkId);
  return new Set(
    harness.plan.chunks
      .slice(0, Math.max(current, 0))
      .filter((c) => c.status === "approved" || c.status === "presented")
      .map((c) => c.id),
  );
}
