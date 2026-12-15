import { createDockview, type DockviewApi } from "dockview-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDock, applyLayout, applyPreset, currentDock, DOCK_PANEL_IDS, layoutKey } from "./layout-presets.js";

const apis: DockviewApi[] = [];
afterEach(() => {
  for (const api of apis.splice(0)) api.dispose();
  vi.restoreAllMocks();
});

/** A real dock in jsdom whose panels render empty divs. */
function dock(): DockviewApi {
  const element = document.createElement("div");
  document.body.append(element);
  const api = createDockview(element, {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  apis.push(api);
  return api;
}

function panelIds(api: DockviewApi): string[] {
  return api.panels.map((panel) => panel.id).sort();
}

describe("layout presets", () => {
  it.each(["learner", "pro", "minimal"] as const)("%s has every panel, with Changes in front", (preset) => {
    const api = dock();
    applyPreset(api, preset);
    expect(panelIds(api)).toEqual([...DOCK_PANEL_IDS].sort());
    expect(api.getPanel("changes")?.api.isActive).toBe(true);
  });

  it("gives the code the whole middle in Learner and Minimal, and splits the review beside it in Pro", () => {
    const api = dock();
    applyPreset(api, "minimal");
    expect(api.groups).toHaveLength(1);
    applyPreset(api, "learner");
    expect(api.groups).toHaveLength(1);
    applyPreset(api, "pro");
    expect(api.groups).toHaveLength(2);
  });

  it("restores a saved arrangement", () => {
    const source = dock();
    applyPreset(source, "pro");
    const saved = currentDock(source);

    const target = dock();
    expect(applyLayout(target, { preset: "custom", dock: saved })).toBe(true);
    expect(target.groups).toHaveLength(2);
    expect(panelIds(target)).toEqual([...DOCK_PANEL_IDS].sort());
  });

  it("leaves out the sidebar's panels and What's next from an arrangement saved before the sidebar", () => {
    const source = dock();
    // The old Learner layout: the plan on the left, code in the middle, notes on the right.
    source.addPanel({ id: "changes", component: "changes" });
    for (const id of ["code", "spec", "review"])
      source.addPanel({ id, component: id, position: { referencePanel: "changes" } });
    source.addPanel({ id: "plan", component: "plan", position: { referencePanel: "changes", direction: "left" } });
    source.addPanel({
      id: "description",
      component: "description",
      position: { referencePanel: "changes", direction: "right" },
    });
    for (const id of ["quiz", "tests"])
      source.addPanel({ id, component: id, position: { referencePanel: "description" } });
    source.addPanel({ id: "next", component: "next", position: { referencePanel: "description", direction: "below" } });
    const saved = currentDock(source);

    const target = dock();
    expect(applyDock(target, saved)).toBe(true);
    expect(panelIds(target)).toEqual([...DOCK_PANEL_IDS].sort());
    expect(target.groups).toHaveLength(1);
  });

  it("adds the Code panel beside the Changes panel to an arrangement saved before it existed", () => {
    const source = dock();
    applyPreset(source, "learner");
    source.getPanel("code")?.api.close();
    const saved = currentDock(source);
    expect(JSON.stringify(saved)).not.toContain('"code"');

    const target = dock();
    expect(applyDock(target, saved)).toBe(true);
    expect(panelIds(target)).toEqual([...DOCK_PANEL_IDS].sort());
    expect(target.getPanel("code")?.group.id).toBe(target.getPanel("changes")?.group.id);
  });

  it("shows this version's panel titles in an arrangement saved before a rename", () => {
    const source = dock();
    applyPreset(source, "learner");
    const saved = JSON.parse(JSON.stringify(currentDock(source)).replaceAll('"title":"HLD"', '"title":"Spec"'));
    expect(JSON.stringify(saved)).toContain('"title":"Spec"');

    const target = dock();
    expect(applyDock(target, saved)).toBe(true);
    expect(target.getPanel("spec")?.title).toBe("HLD");
  });

  it("falls back to Learner when a saved arrangement can't be used", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = dock();
    expect(applyDock(api, { nonsense: true })).toBe(false);
    expect(panelIds(api)).toEqual([...DOCK_PANEL_IDS].sort());

    const noChanges = dock();
    noChanges.addPanel({ id: "plan", component: "plan" });
    expect(applyDock(api, currentDock(noChanges))).toBe(false);
    expect(panelIds(api)).toEqual([...DOCK_PANEL_IDS].sort());

    const partial = dock();
    partial.addPanel({ id: "changes", component: "changes" });
    expect(applyDock(api, currentDock(partial))).toBe(true);
    expect(panelIds(api)).toEqual([...DOCK_PANEL_IDS].sort());
  });

  it("keys a layout by its preset or its arrangement", () => {
    expect(layoutKey({ preset: "pro" })).toBe("pro");
    expect(layoutKey({ preset: "custom", dock: { a: 1 } })).toBe('custom:{"a":1}');
  });
});
