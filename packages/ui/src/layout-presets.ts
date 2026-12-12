import type { DockLayout, LayoutPreset, LayoutSetting } from "@larkcode/schema";
import type { DockviewApi } from "dockview-react";

/** Every panel, by id. A layout must contain all of them: the app brings each to the front when it's needed. */
export const PANEL_IDS = ["changes", "code", "description", "next", "plan", "quiz", "review", "spec", "tests"] as const;
export type PanelId = (typeof PANEL_IDS)[number];

const TITLES: Readonly<Record<PanelId, string>> = {
  changes: "Changes",
  code: "Code",
  description: "Description",
  next: "What's next",
  plan: "Plan",
  quiz: "Quiz",
  review: "Review",
  spec: "Spec",
  tests: "Manual tests",
};

/** The preset names as the Layout menu shows them. */
export const PRESET_LABELS: Readonly<Record<LayoutPreset, string>> = {
  learner: "Learner",
  pro: "Pro",
  minimal: "Minimal",
};

type Position = Parameters<DockviewApi["addPanel"]>[0]["position"];

function add(api: DockviewApi, id: PanelId, position?: Position, initialWidth?: number): void {
  api.addPanel({ id, component: id, title: TITLES[id], position, initialWidth });
}

/**
 * Learner: the plan on the left, code in the middle, the explanation, quiz, manual tests and what's next on the
 * right.
 */
function learner(api: DockviewApi): void {
  add(api, "changes");
  add(api, "code", { referencePanel: "changes" });
  add(api, "spec", { referencePanel: "changes" });
  add(api, "review", { referencePanel: "changes" });
  add(api, "plan", { referencePanel: "changes", direction: "left" }, 300);
  add(api, "description", { referencePanel: "changes", direction: "right" }, 380);
  add(api, "quiz", { referencePanel: "description" });
  add(api, "tests", { referencePanel: "description" });
  add(api, "next", { referencePanel: "description", direction: "below" });
  api.getPanel("description")?.api.setActive();
}

/** Pro: as much room for code as possible; the review beside it, notes in a narrow column, the plan tucked away. */
function pro(api: DockviewApi): void {
  add(api, "changes");
  add(api, "code", { referencePanel: "changes" });
  add(api, "spec", { referencePanel: "changes" });
  add(api, "review", { referencePanel: "changes", direction: "right" }, 420);
  add(api, "description", { referencePanel: "review" });
  add(api, "next", { referencePanel: "review" });
  add(api, "plan", { referencePanel: "review" });
  add(api, "quiz", { referencePanel: "review" });
  add(api, "tests", { referencePanel: "review" });
  api.getPanel("review")?.api.setActive();
}

/** Minimal: one group of tabs; the panel the session needs comes to the front. */
function minimal(api: DockviewApi): void {
  add(api, "changes");
  for (const id of ["code", "description", "next", "plan", "review", "quiz", "tests", "spec"] as const) {
    add(api, id, { referencePanel: "changes" });
  }
}

const PRESETS: Readonly<Record<LayoutPreset, (api: DockviewApi) => void>> = { learner, pro, minimal };

/** Replaces the panels with a preset's arrangement. */
export function applyPreset(api: DockviewApi, preset: LayoutPreset): void {
  api.clear();
  PRESETS[preset](api);
  api.getPanel("changes")?.api.setActive();
}

/**
 * Panels added after layouts could be saved, each with the panel it joins when an arrangement saved before it is
 * loaded: manual tests beside the quiz, the code browser beside the chunk's changes.
 */
const LATER_PANELS: ReadonlyArray<{ id: PanelId; beside: PanelId }> = [
  { id: "tests", beside: "quiz" },
  { id: "code", beside: "changes" },
];

/**
 * Replaces the panels with a saved arrangement, adding any of `LATER_PANELS` it was saved without. Returns false (and
 * leaves the learner preset in place) when it can't be loaded or lacks another panel, such as one saved by another
 * version.
 */
export function applyDock(api: DockviewApi, dock: DockLayout): boolean {
  try {
    api.fromJSON(dock as unknown as Parameters<DockviewApi["fromJSON"]>[0]);
    for (const { id, beside } of LATER_PANELS) {
      if (api.getPanel(id) === undefined && api.getPanel(beside) !== undefined)
        add(api, id, { referencePanel: beside });
    }
    if (PANEL_IDS.every((id) => api.getPanel(id) !== undefined)) return true;
  } catch (err) {
    console.warn("LarkCode: couldn't load the saved layout", err);
  }
  applyPreset(api, "learner");
  return false;
}

/** Brings a panel to the front, putting it back in the focused group first if the user closed it. */
export function showPanel(api: DockviewApi, id: PanelId): void {
  if (api.getPanel(id) === undefined) add(api, id);
  api.getPanel(id)?.api.setActive();
}

/** Applies a project's layout setting. Returns false when a saved arrangement couldn't be used. */
export function applyLayout(api: DockviewApi, layout: LayoutSetting): boolean {
  if (layout.preset === "custom") return applyDock(api, layout.dock);
  applyPreset(api, layout.preset);
  return true;
}

/** The current arrangement, as saved to config.json or a layout file. */
export function currentDock(api: DockviewApi): DockLayout {
  return api.toJSON() as unknown as DockLayout;
}

/** Identifies a layout setting, to tell when the project's setting has changed. */
export function layoutKey(layout: LayoutSetting): string {
  return layout.preset === "custom" ? `custom:${JSON.stringify(layout.dock)}` : layout.preset;
}
