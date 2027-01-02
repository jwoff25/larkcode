import { t, textOf } from "@larkcode/i18n";
import type { HarnessView } from "@larkcode/rpc";
import type { LayoutSetting, Phase } from "@larkcode/schema";
import { type DockviewApi, DockviewReact, type DockviewReadyEvent, themeDark, themeLight } from "dockview-react";
import { type FunctionComponent, useCallback, useEffect, useRef, useState } from "react";
import type { ColorScheme } from "./highlight.js";
import {
  applyDock,
  applyLayout,
  currentDock,
  DOCK_PANEL_IDS,
  type DockPanelId,
  layoutKey,
  PANEL_TITLES,
  showPanel,
} from "./layout-presets.js";
import { ChangesPanel } from "./panels/changes-panel.js";
import { CodePanel } from "./panels/code-panel.js";
import { HistoryPanel } from "./panels/history-panel.js";
import { ManualTestsPanel } from "./panels/manual-tests-panel.js";
import { PlanPanel } from "./panels/plan-panel.js";
import { QuizPanel } from "./panels/quiz-panel.js";
import { ReviewPanel } from "./panels/review-panel.js";
import { useLanguage } from "./use-language.js";
import type { PlanView } from "./workspace-nav.js";

/** The panels, by dockview component name. Each reads the session from context. */
const PANELS: Readonly<Record<DockPanelId, FunctionComponent>> = {
  changes: ChangesPanel,
  quiz: QuizPanel,
  tests: ManualTestsPanel,
  plan: PlanPanel,
  code: CodePanel,
  history: HistoryPanel,
  review: ReviewPanel,
};

/** Where this window remembers how the user last arranged a project's panels (dragging isn't saved to the project). */
export function layoutStorageKey(projectRoot: string): string {
  // v3: the panels became one row of tabs (the sidebar's panels joined the dock), so older arrangements start afresh.
  return `larkcode.layout.v3:${projectRoot}`;
}

/** The arrangement remembered for a project, and the project layout it started from. */
interface Remembered {
  basis: string;
  dock: Record<string, unknown>;
}

function recall(projectRoot: string): Remembered | undefined {
  try {
    const saved = localStorage.getItem(layoutStorageKey(projectRoot));
    if (!saved) return undefined;
    const parsed: unknown = JSON.parse(saved);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { basis, dock } = parsed as Partial<Remembered>;
    return typeof basis === "string" && typeof dock === "object" && dock !== null ? { basis, dock } : undefined;
  } catch (err) {
    // Storage that's unavailable or holds something else: start from the project's layout.
    console.warn("LarkCode: couldn't read the remembered layout", err);
    return undefined;
  }
}

function remember(projectRoot: string, remembered: Remembered): void {
  try {
    localStorage.setItem(layoutStorageKey(projectRoot), JSON.stringify(remembered));
  } catch (err) {
    // Remembering the arrangement is a convenience; losing it isn't worth interrupting the user.
    console.warn("LarkCode: couldn't remember the layout", err);
  }
}

/** The panel that needs the user in `phase`, brought to the front when the session gets there. */
export function focusPanelFor(phase: Phase): DockPanelId {
  switch (phase) {
    case "INIT":
    case "SPEC":
    case "SPEC_REVIEW":
      return "plan";
    case "RECONCILE":
      return "review";
    case "QUIZ":
      return "quiz";
    case "VERIFY":
      return "tests";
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

/** The design the Plan panel shows in `phase`: the HLD until it's approved, then the LLD. */
export function planViewFor(phase: Phase): PlanView {
  return phase === "INIT" || phase === "SPEC" || phase === "SPEC_REVIEW" ? "hld" : "lld";
}

/** Something that has just become ready for the user, and the panel that shows it. */
export interface FocusMoment {
  panel: DockPanelId;
  /** Changes whenever something new is ready, even when it's for the same panel (a revised spec, the next chunk). */
  key: string;
}

/** The parts of the session that say what is ready. */
export type FocusInputs = Pick<
  HarnessView,
  "phase" | "chunkId" | "spec" | "plan" | "replan" | "quiz" | "manualTests" | "review"
>;

/**
 * What is ready for the user right now, or undefined while LarkCode is still working on it (writing the spec, the
 * plan or the next chunk), so the panels aren't switched under the user before there's anything new to see.
 */
export function focusMomentFor(harness: FocusInputs): FocusMoment | undefined {
  const { phase, chunkId } = harness;
  switch (phase) {
    case "INIT":
    case "SPEC":
    case "ANSWER_KEY":
    case "PLAN":
    case "GENERATE_CHUNK":
    case "REPLAN":
    case "CHECKPOINT":
    case "REWIND":
      return undefined;
    case "SPEC_REVIEW":
      return { panel: "plan", key: `${phase}|${harness.spec ?? ""}` };
    case "PLAN_REVIEW":
      return { panel: "plan", key: `${phase}|${JSON.stringify(harness.plan)}` };
    case "REPLAN_REVIEW":
      return { panel: "plan", key: `${phase}|${JSON.stringify(harness.replan)}` };
    // A chunk that has just arrived shows its changes first: the quiz and the manual tests come to the front only once
    // their questions or test cases are written, not while they're still a button to press.
    case "QUIZ": {
      const rounds = harness.quiz?.rounds.length ?? 0;
      return { panel: rounds > 0 ? "quiz" : "changes", key: `${phase}|${chunkId}|${rounds}` };
    }
    case "VERIFY": {
      const isWritten = harness.manualTests?.isWritten ?? false;
      return { panel: isWritten ? "tests" : "changes", key: `${phase}|${chunkId}|${isWritten}` };
    }
    case "RECONCILE":
      return { panel: "review", key: `${phase}|${chunkId}|${JSON.stringify(harness.review)}` };
    default:
      return { panel: focusPanelFor(phase), key: `${phase}|${chunkId}` };
  }
}

/** Gives every panel's tab its title in the language LarkCode is shown in. */
function titlePanels(api: DockviewApi): void {
  for (const id of DOCK_PANEL_IDS) api.getPanel(id)?.api.setTitle(textOf(PANEL_TITLES[id]));
}

/** The dock's state and how the Layout menu changes it. */
export interface DockController {
  /** Undefined until the dock has rendered. */
  api: DockviewApi | undefined;
  onReady(event: DockviewReadyEvent): void;
  /**
   * Shows `layout` now and treats it as the project's layout, so saving it to the project doesn't lay the panels
   * out again. Returns false when a saved arrangement couldn't be loaded.
   */
  show(layout: LayoutSetting): boolean;
}

/**
 * Keeps the dock in step with the project's layout setting (`config.json`). The user's own dragging is remembered
 * per project in this window; when the project's setting changes (from the Layout menu, another window or a
 * teammate's commit), the panels are laid out from it again.
 */
export function useDockController(
  layout: LayoutSetting,
  projectRoot: string,
  /** The panel the session needs now, put in front whenever the panels are laid out afresh. */
  needed: DockPanelId,
  onProblem: (message: string) => void,
): DockController {
  const [api, setApi] = useState<DockviewApi | undefined>(undefined);
  const applied = useRef<string | undefined>(undefined);
  const problem = useRef(onProblem);
  problem.current = onProblem;
  const focus = useRef(needed);
  focus.current = needed;

  const lay = useCallback((target: DockviewApi, setting: LayoutSetting): boolean => {
    applied.current = layoutKey(setting);
    const ok = applyLayout(target, setting);
    titlePanels(target);
    if (!ok) problem.current(t`The project's saved layout couldn't be loaded, so the Learner layout is shown.`);
    // A fresh arrangement starts with the panel the session needs in front.
    target.getPanel(focus.current)?.api.setActive();
    return ok;
  }, []);

  const onReady = ({ api: readyApi }: DockviewReadyEvent) => {
    const key = layoutKey(layout);
    const remembered = recall(projectRoot);
    if (remembered?.basis === key && applyDock(readyApi, remembered.dock)) {
      applied.current = key;
      readyApi.getPanel(focus.current)?.api.setActive();
    } else {
      lay(readyApi, layout);
    }
    readyApi.onDidLayoutChange(() => {
      if (applied.current !== undefined) {
        remember(projectRoot, { basis: applied.current, dock: currentDock(readyApi) });
      }
    });
    setApi(readyApi);
  };

  // Re-lay only when the setting really changes (`key`), not whenever a fresh view brings an equal object.
  const latest = useRef(layout);
  latest.current = layout;
  const key = layoutKey(layout);
  useEffect(() => {
    if (api && applied.current !== key) lay(api, latest.current);
  }, [api, key, lay]);

  return {
    api,
    onReady,
    show: (setting) => (api ? lay(api, setting) : false),
  };
}

/**
 * Dockable, tabbable panels beside the chat (drag tabs to split or regroup). Whenever something new is ready for one
 * of them (the spec, a chunk, a quiz, a review of the user's edits), it comes to the front, even if the user had
 * another tab open in its group.
 */
export function DockLayout({
  scheme,
  focus,
  dock,
}: {
  scheme: ColorScheme;
  focus: FocusMoment | undefined;
  dock: DockController;
}) {
  const { api } = dock;
  const panel = focus?.panel;
  const key = focus?.key;
  const language = useLanguage();

  // A saved arrangement carries the titles of the language it was saved in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the titles change with `language`
  useEffect(() => {
    if (api) titlePanels(api);
  }, [api, language]);

  useEffect(() => {
    if (api && panel && key !== undefined) showPanel(api, panel);
  }, [api, panel, key]);

  return (
    <div className="dock">
      <DockviewReact components={PANELS} onReady={dock.onReady} theme={scheme === "dark" ? themeDark : themeLight} />
    </div>
  );
}
