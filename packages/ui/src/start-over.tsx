import type { HarnessView } from "@larkcode/rpc";
import type { Phase } from "@larkcode/schema";
import { useState } from "react";
import { useSessionContext } from "./session-context.js";

/** Where the task can start over from. */
export type StartOverTarget = "plan" | "spec" | "fresh";

/** Phases before a spec exists, with no task to start over. */
const NO_TASK_PHASES: readonly Phase[] = ["INIT", "SPEC"];
/** Phases before the spec is approved, with no plan to start over from. */
const NO_PLAN_PHASES: readonly Phase[] = ["INIT", "SPEC", "SPEC_REVIEW", "ANSWER_KEY", "PLAN"];

const CHOICES: ReadonlyArray<{ to: StartOverTarget; label: string; confirm: string }> = [
  {
    to: "plan",
    label: "From the plan",
    confirm: "Takes every delivered chunk out of your files and waits at the plan's review.",
  },
  {
    to: "spec",
    label: "From the spec",
    confirm: "Takes every delivered chunk out of your files, drops the plan and waits at the spec's review.",
  },
  {
    to: "fresh",
    label: "New task",
    confirm: "Takes every delivered chunk out of your files and clears the spec, for a new request.",
  },
];

/** The ways the task in `harness` can start over now: none before there is a task, and never to where it already is. */
export function startOverTargets(harness: Pick<HarnessView, "phase" | "plan">): StartOverTarget[] {
  const { phase } = harness;
  if (NO_TASK_PHASES.includes(phase)) return [];
  const targets: StartOverTarget[] = [];
  if (!NO_PLAN_PHASES.includes(phase) && phase !== "PLAN_REVIEW" && harness.plan.chunks.length > 0)
    targets.push("plan");
  if (phase !== "SPEC_REVIEW") targets.push("spec");
  targets.push("fresh");
  return targets;
}

/**
 * A small "Start over" menu on the decision card, so the user is never stuck in the phase they are in: pick where to
 * start over from, then confirm. Everything is saved in a checkpoint first.
 */
export function StartOverMenu({ harness, disabled }: { harness: HarnessView; disabled: boolean }) {
  const { controls } = useSessionContext();
  const [isOpen, setOpen] = useState(false);
  const [picked, setPicked] = useState<StartOverTarget | undefined>(undefined);
  const targets = startOverTargets(harness);
  if (targets.length === 0) return null;
  const choice = CHOICES.find((c) => c.to === picked);
  const close = () => {
    setOpen(false);
    setPicked(undefined);
  };

  if (choice) {
    return (
      <div className="start-over-confirm">
        <p>{choice.confirm} Everything as it is now is saved in a checkpoint first.</p>
        <div className="decision-actions">
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={() => {
              close();
              void controls.run(RUN_LABELS[choice.to], "session.restart", { to: choice.to });
            }}
          >
            Start over
          </button>
          <button type="button" onClick={close}>
            Never mind
          </button>
        </div>
      </div>
    );
  }

  return (
    <span className="start-over">
      <button
        type="button"
        className="ghost"
        aria-expanded={isOpen}
        disabled={disabled}
        onClick={() => setOpen(!isOpen)}
      >
        Start over…
      </button>
      {isOpen ? (
        <span className="start-over-choices">
          {CHOICES.filter((c) => targets.includes(c.to)).map((c) => (
            <button key={c.to} type="button" disabled={disabled} onClick={() => setPicked(c.to)}>
              {c.label}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

const RUN_LABELS: Readonly<Record<StartOverTarget, string>> = {
  plan: "Start over from the plan",
  spec: "Start over from the spec",
  fresh: "Start a new task",
};
