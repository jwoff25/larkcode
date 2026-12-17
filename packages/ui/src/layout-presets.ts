import type { DockLayout, LayoutPreset, LayoutSetting } from "@larkcode/schema";
import type { DockviewApi } from "dockview-react";

/**
 * The panels in the middle dock, by id. A layout must contain all of them: the app brings each to the front when it's
 * needed.
 */
export const DOCK_PANEL_IDS = ["changes", "code", "review", "spec"] as const;
export type DockPanelId = (typeof DOCK_PANEL_IDS)[number];

/** The panels in the sliding sidebar on the right, in the order its tabs show them. */
export const SIDE_PANEL_IDS = ["plan", "description", "quiz", "tests", "history"] as const;
export type SidePanelId = (typeof SIDE_PANEL_IDS)[number];

export type PanelId = DockPanelId | SidePanelId;

export function isDockPanel(id: PanelId): id is DockPanelId {
  return (DOCK_PANEL_IDS as readonly string[]).includes(id);
}

export const PANEL_TITLES: Readonly<Record<PanelId, string>> = {
  changes: "Changes",
  code: "Code",
  description: "Description",
  history: "History",
  plan: "LLD",
  quiz: "Quiz",
  review: "Review",
  spec: "HLD",
  tests: "Manual tests",
};

/** The preset names as the Layout menu shows them. */
export const PRESET_LABELS: Readonly<Record<LayoutPreset, string>> = {
  learner: "Learner",
  pro: "Pro",
  minimal: "Minimal",
};

type Position = Parameters<DockviewApi["addPanel"]>[0]["position"];

function add(api: DockviewApi, id: DockPanelId, position?: Position, initialWidth?: number): void {
  api.addPanel({ id, component: id, title: PANEL_TITLES[id], position, initialWidth });
}

/** Learner: the chunk's changes, the code, the spec and any review as tabs, so the code gets the whole middle. */
function learner(api: DockviewApi): void {
  add(api, "changes");
  for (const id of ["code", "spec", "review"] as const) add(api, id, { referencePanel: "changes" });
}

/** Pro: the review of the user's own edits beside the code, so both show at once. */
function pro(api: DockviewApi): void {
  add(api, "changes");
  add(api, "code", { referencePanel: "changes" });
  add(api, "spec", { referencePanel: "changes" });
  add(api, "review", { referencePanel: "changes", direction: "right" }, 420);
}

/** Minimal: one group of tabs; the panel the session needs comes to the front. */
function minimal(api: DockviewApi): void {
  add(api, "changes");
  for (const id of ["code", "review", "spec"] as const) add(api, id, { referencePanel: "changes" });
}

const PRESETS: Readonly<Record<LayoutPreset, (api: DockviewApi) => void>> = { learner, pro, minimal };

/** Replaces the panels with a preset's arrangement. */
export function applyPreset(api: DockviewApi, preset: LayoutPreset): void {
  api.clear();
  PRESETS[preset](api);
  api.getPanel("changes")?.api.setActive();
}

type Json = Record<string, unknown>;

function isJson(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A grid node (dockview's serialised branch or leaf) with only the views in `keep`, or undefined when none are left. */
function pruneNode(node: unknown, keep: ReadonlySet<string>): Json | undefined {
  if (!isJson(node)) return undefined;
  if (node.type === "leaf" && isJson(node.data) && Array.isArray(node.data.views)) {
    const views = node.data.views.filter((view): view is string => typeof view === "string" && keep.has(view));
    if (views.length === 0) return undefined;
    const activeView = views.includes(node.data.activeView as string) ? node.data.activeView : views[0];
    return { ...node, data: { ...node.data, views, activeView } };
  }
  if (node.type === "branch" && Array.isArray(node.data)) {
    const data = node.data.map((child) => pruneNode(child, keep)).filter((child) => child !== undefined);
    return data.length === 0 ? undefined : { ...node, data };
  }
  return node;
}

/**
 * A saved arrangement with only the dock's panels. Arrangements saved before the sidebar also hold the plan,
 * description, quiz and manual tests (now in the sidebar) and What's next (gone).
 */
export function pruneDock(dock: DockLayout): DockLayout {
  const keep: ReadonlySet<string> = new Set(DOCK_PANEL_IDS);
  if (!isJson(dock.grid) || !isJson(dock.panels)) return dock;
  const root = pruneNode(dock.grid.root, keep);
  if (root === undefined) return dock;
  // Titles come from this version, so a layout saved before a rename (such as Spec to HLD) shows the new name.
  const panels = Object.fromEntries(
    Object.entries(dock.panels)
      .filter(([id]) => keep.has(id))
      .map(([id, panel]) => [id, isJson(panel) ? { ...panel, title: PANEL_TITLES[id as DockPanelId] } : panel]),
  );
  return { ...dock, grid: { ...dock.grid, root }, panels };
}

/**
 * Replaces the panels with a saved arrangement, without the panels that now live in the sidebar, and adds any dock
 * panel it was saved without beside Changes. Returns false (and leaves the learner preset in place) when it can't be
 * loaded or has no Changes panel, such as one saved by another version.
 */
export function applyDock(api: DockviewApi, dock: DockLayout): boolean {
  try {
    api.fromJSON(pruneDock(dock) as unknown as Parameters<DockviewApi["fromJSON"]>[0]);
    if (api.getPanel("changes") !== undefined) {
      for (const id of DOCK_PANEL_IDS) {
        if (api.getPanel(id) === undefined) add(api, id, { referencePanel: "changes" });
      }
      return true;
    }
  } catch (err) {
    console.warn("LarkCode: couldn't load the saved layout", err);
  }
  applyPreset(api, "learner");
  return false;
}

/** Brings a panel to the front, putting it back in the focused group first if the user closed it. */
export function showPanel(api: DockviewApi, id: DockPanelId): void {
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
