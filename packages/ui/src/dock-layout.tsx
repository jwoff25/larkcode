import type { Phase } from "@stepwise/schema";
import { type DockviewApi, DockviewReact, type DockviewReadyEvent, themeDark, themeLight } from "dockview-react";
import { type FunctionComponent, useEffect, useState } from "react";
import type { ColorScheme } from "./highlight.js";
import { ChangesPanel } from "./panels/changes-panel.js";
import { DescriptionPanel } from "./panels/description-panel.js";
import { NextPanel } from "./panels/next-panel.js";
import { PlanPanel } from "./panels/plan-panel.js";
import { QuizPanel } from "./panels/quiz-panel.js";
import { ReviewPanel } from "./panels/review-panel.js";
import { SpecPanel } from "./panels/spec-panel.js";

/** The panels, by dockview component name. Each reads the session from context. */
const PANELS: Readonly<Record<string, FunctionComponent>> = {
  changes: ChangesPanel,
  description: DescriptionPanel,
  next: NextPanel,
  plan: PlanPanel,
  quiz: QuizPanel,
  review: ReviewPanel,
  spec: SpecPanel,
};

/** Where the layout is remembered between launches (per window origin; layout presets in config.json come later). */
const LAYOUT_STORAGE_KEY = "larkcode.layout.v1";

/** The default layout: the plan on the left, code in the middle, the explanation and what's next on the right. */
export function addDefaultPanels(api: DockviewApi): void {
  api.addPanel({ id: "changes", component: "changes", title: "Changes" });
  api.addPanel({ id: "spec", component: "spec", title: "Spec", position: { referencePanel: "changes" } });
  api.addPanel({ id: "review", component: "review", title: "Review", position: { referencePanel: "changes" } });
  api.addPanel({
    id: "plan",
    component: "plan",
    title: "Plan",
    position: { referencePanel: "changes", direction: "left" },
    initialWidth: 300,
  });
  api.addPanel({
    id: "description",
    component: "description",
    title: "Description",
    position: { referencePanel: "changes", direction: "right" },
    initialWidth: 380,
  });
  api.addPanel({ id: "quiz", component: "quiz", title: "Quiz", position: { referencePanel: "description" } });
  api.addPanel({
    id: "next",
    component: "next",
    title: "What's next",
    position: { referencePanel: "description", direction: "below" },
  });
  // The quiz shares the description's group; the explanation comes first.
  api.getPanel("description")?.api.setActive();
  api.getPanel("changes")?.api.setActive();
}

function restoreLayout(api: DockviewApi): boolean {
  try {
    const saved = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!saved) return false;
    api.fromJSON(JSON.parse(saved));
    return Object.keys(PANELS).every((id) => api.getPanel(id) !== undefined);
  } catch (err) {
    // A layout saved by another version, or storage that's unavailable: start from the default layout.
    console.warn("LarkCode: couldn't restore the saved layout", err);
    return false;
  }
}

function saveLayout(api: DockviewApi): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(api.toJSON()));
  } catch (err) {
    // Remembering the layout is a convenience; losing it isn't worth interrupting the user.
    console.warn("LarkCode: couldn't save the layout", err);
  }
}

/** The panel that needs the user in `phase`, brought to the front when the session gets there. */
export function focusPanelFor(phase: Phase): string {
  switch (phase) {
    case "INIT":
    case "SPEC":
    case "SPEC_REVIEW":
      return "spec";
    case "RECONCILE":
      return "review";
    case "QUIZ":
      return "quiz";
    case "ANSWER_KEY":
    case "PLAN":
    case "PLAN_REVIEW":
    case "REPLAN":
    case "REPLAN_REVIEW":
      return "plan";
    default:
      return "changes";
  }
}

/**
 * Dockable, tabbable panels (drag tabs to split or regroup). The arrangement is remembered. When the session moves
 * to a phase that needs a particular panel (the spec, the review, the plan), that panel comes to the front.
 */
export function DockLayout({ scheme, phase }: { scheme: ColorScheme; phase: Phase }) {
  const [api, setApi] = useState<DockviewApi | undefined>(undefined);
  const focusId = focusPanelFor(phase);

  useEffect(() => {
    api?.getPanel(focusId)?.api.setActive();
  }, [api, focusId]);

  const onReady = ({ api: readyApi }: DockviewReadyEvent) => {
    if (!restoreLayout(readyApi)) {
      readyApi.clear();
      addDefaultPanels(readyApi);
    }
    readyApi.onDidLayoutChange(() => saveLayout(readyApi));
    setApi(readyApi);
  };
  return (
    <div className="dock">
      <DockviewReact components={PANELS} onReady={onReady} theme={scheme === "dark" ? themeDark : themeLight} />
    </div>
  );
}
