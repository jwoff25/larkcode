import { type Mode, ModeSchema } from "@stepwise/schema";
import { useState } from "react";
import { useSessionContext } from "./session-context.js";

const MODE_DESCRIPTIONS: Readonly<Record<Mode, string>> = {
  learn: "Learn: deep explanations of every chunk.",
  pro: "Pro: short why-notes and fast approvals.",
  custom: "Custom: start from the defaults and tune .harness/config.json.",
};

/** Shown for a folder without `.harness/`: set LarkCode up in it, or pick another folder. */
export function SetupScreen({ projectName }: { projectName: string }) {
  const { state, controls } = useSessionContext();
  const [mode, setMode] = useState<Mode>("learn");
  const isBusy = state.busy !== undefined;
  return (
    <main className="start">
      <h1>{projectName}</h1>
      <p>
        LarkCode isn't set up in this folder yet. Setting it up creates a .harness/ folder (and a git repository if
        there isn't one).
      </p>
      <fieldset>
        <legend>How should LarkCode explain things?</legend>
        {ModeSchema.options.map((option) => (
          <label key={option} className="radio">
            <input type="radio" name="mode" value={option} checked={mode === option} onChange={() => setMode(option)} />
            {MODE_DESCRIPTIONS[option]}
          </label>
        ))}
      </fieldset>
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={isBusy}
          onClick={() => void controls.run("Setting up LarkCode", "session.init", { mode })}
        >
          Set up LarkCode here
        </button>
        <button type="button" disabled={isBusy} onClick={() => void controls.chooseProject()}>
          Open a different folder…
        </button>
      </div>
    </main>
  );
}
