import type { RecoveryView } from "@larkcode/rpc";
import { HARNESS_REPAIR_HINTS } from "@larkcode/schema";
import { useState } from "react";
import { useSessionContext } from "./session-context.js";

type Props = {
  projectName: string;
  recovery: RecoveryView;
};

/**
 * Shown instead of the workspace when the project's `.harness/` can't be read: what is wrong, and the ways out
 * (repair in place, restore from a checkpoint, start fresh). Every way backs the old files up first and leaves the
 * project's code alone.
 */
export function RecoveryScreen({ projectName, recovery }: Props) {
  const { state, controls } = useSessionContext();
  const [isConfirmingReset, setConfirmingReset] = useState(false);
  const isBusy = state.busy !== undefined;
  const canRepair = recovery.problems.some((problem) => problem.repair !== "restore");
  const { restorePoint } = recovery;

  return (
    <main className="start recovery">
      <h1>{projectName}</h1>
      <p>
        Some of LarkCode's files in this project's .harness/ folder are broken, so the session can't open as it is. Your
        code is fine: none of the choices below change it, and each one backs the old files up first.
      </p>
      <section aria-label="Problems">
        <h2>What's wrong</h2>
        <ul className="recovery-problems">
          {recovery.problems.map((problem) => (
            <li key={`${problem.file}:${problem.message}`}>
              <code>.harness/{problem.file}</code> <span className="recovery-message">{problem.message}</span>
              <p className="muted recovery-hint">{HARNESS_REPAIR_HINTS[problem.repair]}</p>
            </li>
          ))}
        </ul>
      </section>
      <div className="actions">
        {canRepair ? (
          <button
            type="button"
            className="primary"
            disabled={isBusy}
            onClick={() => void controls.run("Repairing LarkCode's files", "session.recover", { method: "repair" })}
          >
            Repair
          </button>
        ) : null}
        {restorePoint ? (
          <button
            type="button"
            className={canRepair ? undefined : "primary"}
            disabled={isBusy}
            onClick={() => void controls.run("Restoring LarkCode's files", "session.recover", { method: "restore" })}
          >
            Restore from checkpoint {restorePoint.label}
          </button>
        ) : null}
        <button type="button" disabled={isBusy} onClick={() => setConfirmingReset(true)}>
          Start fresh…
        </button>
        <button type="button" disabled={isBusy} onClick={() => void controls.chooseProject()}>
          Open a different folder…
        </button>
      </div>
      {restorePoint ? (
        <p className="muted">
          The checkpoint {restorePoint.label} was taken {new Date(restorePoint.date).toLocaleString()}. LarkCode treats
          what changed in your code since then as your edits.
        </p>
      ) : null}
      {isConfirmingReset ? (
        <div className="start-over-confirm">
          <p>
            Starting fresh removes this project's .harness/ folder, with its spec, plan and chat, after saving a copy.
            You then set LarkCode up again; your code stays as it is.
          </p>
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={isBusy}
              onClick={() => void controls.run("Starting fresh", "session.recover", { method: "reset" })}
            >
              Start fresh
            </button>
            <button type="button" disabled={isBusy} onClick={() => setConfirmingReset(false)}>
              Keep the files
            </button>
          </div>
        </div>
      ) : null}
    </main>
  );
}
