import type { HarnessView, SessionView } from "@stepwise/rpc";
import { type LayoutPreset, LayoutPresetSchema } from "@stepwise/schema";
import { useId } from "react";
import type { DockController } from "./dock-layout.js";
import { currentDock, PRESET_LABELS } from "./layout-presets.js";
import { useSessionContext } from "./session-context.js";

const PROJECT_LAYOUT = "custom";

/**
 * The Layout controls in the header: pick a preset, save the current arrangement to the project
 * (`.harness/config.json`), or share it as a file.
 */
export function LayoutMenu({ view, harness, dock }: { view: SessionView; harness: HarnessView; dock: DockController }) {
  const { state, controls } = useSessionContext();
  const selectId = useId();
  const isBusy = state.busy !== undefined;
  const { api } = dock;
  const current = harness.layout.preset;

  const choose = (value: string) => {
    const parsed = LayoutPresetSchema.safeParse(value);
    if (!parsed.success) return;
    const preset: LayoutPreset = parsed.data;
    dock.show({ preset });
    void controls.run("Saving the layout", "session.saveLayout", { layout: { preset } });
  };

  const saveToProject = () => {
    if (!api) return;
    const layout = { preset: "custom" as const, dock: currentDock(api) };
    dock.show(layout);
    void controls.run("Saving the layout", "session.saveLayout", { layout });
  };

  const exportLayout = async () => {
    if (!api) return;
    const result = await controls.request("app.exportLayout", {
      name: `${view.projectName} layout`,
      dock: currentDock(api),
    });
    if (result?.path) controls.showNotice(`Exported the layout to ${result.path}.`);
  };

  const importLayout = async () => {
    const file = await controls.request("app.importLayout", {});
    if (!file) return;
    const layout = { preset: "custom" as const, dock: file.dock };
    if (!dock.show(layout)) return;
    await controls.run("Saving the layout", "session.saveLayout", { layout });
  };

  return (
    <div className="layout-menu">
      <label htmlFor={selectId}>Layout</label>
      <select id={selectId} value={current} disabled={isBusy || !api} onChange={(event) => choose(event.target.value)}>
        {LayoutPresetSchema.options.map((preset) => (
          <option key={preset} value={preset}>
            {PRESET_LABELS[preset]}
          </option>
        ))}
        {current === PROJECT_LAYOUT ? <option value={PROJECT_LAYOUT}>Project layout</option> : null}
      </select>
      <button type="button" disabled={isBusy || !api} onClick={saveToProject}>
        Save to project
      </button>
      <button type="button" disabled={isBusy || !api} onClick={() => void exportLayout()}>
        Export…
      </button>
      <button type="button" disabled={isBusy || !api} onClick={() => void importLayout()}>
        Import…
      </button>
    </div>
  );
}
