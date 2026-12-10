import { createDockview, type DockviewApi } from "dockview-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDock, applyLayout, applyPreset, currentDock, layoutKey, PANEL_IDS } from "./layout-presets.js";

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
    expect(panelIds(api)).toEqual([...PANEL_IDS].sort());
    expect(api.getPanel("changes")?.api.isActive).toBe(true);
  });

  it("arranges the panels differently: Minimal in one group, Learner in four", () => {
    const api = dock();
    applyPreset(api, "minimal");
    expect(api.groups).toHaveLength(1);
    applyPreset(api, "learner");
    expect(api.groups).toHaveLength(4);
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
    expect(panelIds(target)).toEqual([...PANEL_IDS].sort());
  });

  it("adds the Manual tests panel beside the Quiz panel to an arrangement saved before it existed", () => {
    const source = dock();
    applyPreset(source, "pro");
    source.getPanel("tests")?.api.close();
    const saved = currentDock(source);
    expect(JSON.stringify(saved)).not.toContain('"tests"');

    const target = dock();
    expect(applyDock(target, saved)).toBe(true);
    expect(panelIds(target)).toEqual([...PANEL_IDS].sort());
    expect(target.getPanel("tests")?.group.id).toBe(target.getPanel("quiz")?.group.id);
  });

  it("adds the Code panel beside the Changes panel to an arrangement saved before it existed", () => {
    const source = dock();
    applyPreset(source, "learner");
    source.getPanel("code")?.api.close();
    const saved = currentDock(source);
    expect(JSON.stringify(saved)).not.toContain('"code"');

    const target = dock();
    expect(applyDock(target, saved)).toBe(true);
    expect(panelIds(target)).toEqual([...PANEL_IDS].sort());
    expect(target.getPanel("code")?.group.id).toBe(target.getPanel("changes")?.group.id);
  });

  it("falls back to Learner when a saved arrangement can't be used", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = dock();
    expect(applyDock(api, { nonsense: true })).toBe(false);
    expect(panelIds(api)).toEqual([...PANEL_IDS].sort());

    const partial = dock();
    partial.addPanel({ id: "changes", component: "changes" });
    expect(applyDock(api, currentDock(partial))).toBe(false);
    expect(api.groups).toHaveLength(4);
  });

  it("keys a layout by its preset or its arrangement", () => {
    expect(layoutKey({ preset: "pro" })).toBe("pro");
    expect(layoutKey({ preset: "custom", dock: { a: 1 } })).toBe('custom:{"a":1}');
  });
});
