import type { Phase } from "@larkcode/schema";
import {
  type FunctionComponent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { FocusMoment } from "./dock-layout.js";
import { Close, Pin } from "./icons.js";
import { PANEL_TITLES, SIDE_PANEL_IDS, type SidePanelId } from "./layout-presets.js";
import { DescriptionPanel } from "./panels/description-panel.js";
import { HistoryPanel } from "./panels/history-panel.js";
import { ManualTestsPanel } from "./panels/manual-tests-panel.js";
import { PlanPanel } from "./panels/plan-panel.js";
import { QuizPanel } from "./panels/quiz-panel.js";

const PANELS: Readonly<Record<SidePanelId, FunctionComponent>> = {
  plan: PlanPanel,
  description: DescriptionPanel,
  quiz: QuizPanel,
  tests: ManualTestsPanel,
  history: HistoryPanel,
};

/** Where the window remembers whether the user keeps the sidebar open, and how wide they made it. */
export const SIDEBAR_PINNED_STORAGE_KEY = "larkcode.sidebarPinned";
export const SIDEBAR_WIDTH_STORAGE_KEY = "larkcode.sidebarWidth";
export const SIDEBAR_MIN_WIDTH = 280;
export const SIDEBAR_MAX_WIDTH = 720;
const SIDEBAR_DEFAULT_WIDTH = 400;

/** How long the pointer rests on a tab before the sidebar slides out, and how long it may stray before it slides back. */
export const PEEK_OPEN_DELAY_MS = 120;
export const PEEK_CLOSE_DELAY_MS = 300;

/**
 * How the sidebar shows: `closed` (only its tabs), `peek` (sliding over the code while hovered), `open` (taking its
 * own column until closed) or `pinned` (kept open, like the old fixed layout, and remembered by the window).
 */
export type SideBarState = "closed" | "peek" | "open" | "pinned";

/**
 * Phases whose sidebar panel the user has to work in: the sidebar opens itself on it and closes again once the
 * session moves on, unless the user opened or pinned it themselves.
 */
const AUTO_OPEN: ReadonlySet<Phase> = new Set(["PLAN_REVIEW", "REPLAN_REVIEW", "QUIZ", "VERIFY"]);

export function isAutoOpenPhase(phase: Phase): boolean {
  return AUTO_OPEN.has(phase);
}

function isSidePanel(id: string): id is SidePanelId {
  return (SIDE_PANEL_IDS as readonly string[]).includes(id);
}

/** `width` kept between the sidebar's limits. */
export function clampSideBarWidth(width: number): number {
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

function readPinned(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_PINNED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function readWidth(): number {
  try {
    const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampSideBarWidth(saved) : SIDEBAR_DEFAULT_WIDTH;
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    // Remembering the sidebar is a convenience; losing it isn't worth interrupting the user.
    console.warn("LarkCode: couldn't remember the sidebar", err);
  }
}

/** The sidebar's state and what the user (and the session) can do to it. */
export interface SideBarController {
  state: SideBarState;
  tab: SidePanelId;
  width: number;
  /** The tab whose panel is waiting on the user (the plan to approve, the quiz, the manual tests), if any. */
  attention: SidePanelId | undefined;
  /** Clicking a tab: opens the sidebar on it and keeps it open, or closes it when that tab is already open. */
  choose(tab: SidePanelId): void;
  /** Hovering a tab: slides the sidebar out over the code on it, unless it's already open. */
  hover(tab: SidePanelId): void;
  /** The pointer is over the sidebar again: don't slide it back. */
  stay(): void;
  /** The pointer left the sidebar: slide it back soon if it's only peeking. */
  leave(): void;
  close(): void;
  setPinned(isPinned: boolean): void;
  setWidth(width: number, remember: boolean): void;
}

/**
 * Keeps the sidebar in step with the session: when something new is ready in one of its panels, that tab comes to the
 * front, and when the user has work to do there (approving the plan, the quiz, the manual tests) the sidebar opens
 * itself and closes again once that's done.
 */
export function useSideBar(phase: Phase, focus: FocusMoment | undefined): SideBarController {
  const [tab, setTab] = useState<SidePanelId>("description");
  const [isPinned, setPinnedState] = useState(readPinned);
  const [isOpen, setOpen] = useState(false);
  const [isPeeking, setPeeking] = useState(false);
  const [width, setWidthState] = useState(readWidth);
  // Opened by the session rather than the user, so it closes itself again when the session moves on.
  const autoOpened = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearTimer = useCallback(() => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  useEffect(() => clearTimer, [clearTimer]);

  const panel = focus?.panel;
  const key = focus?.key;
  useEffect(() => {
    if (panel === undefined || key === undefined) return;
    if (isSidePanel(panel)) {
      setTab(panel);
      if (isAutoOpenPhase(phase)) {
        setOpen((wasOpen) => {
          if (!wasOpen) autoOpened.current = true;
          return true;
        });
      }
    } else if (panel === "changes") {
      // A new chunk: its explanation replaces the finished quiz or manual tests.
      setTab((current) => (current === "quiz" || current === "tests" ? "description" : current));
    }
    // Only when something new is ready (`key`), not on every render.
  }, [panel, key, phase]);

  useEffect(() => {
    if (autoOpened.current && !isAutoOpenPhase(phase)) {
      autoOpened.current = false;
      setOpen(false);
    }
  }, [phase]);

  const state: SideBarState = isPinned ? "pinned" : isOpen ? "open" : isPeeking ? "peek" : "closed";
  const isDocked = state === "open" || state === "pinned";

  const setPinned = (pinned: boolean) => {
    setPinnedState(pinned);
    store(SIDEBAR_PINNED_STORAGE_KEY, String(pinned));
    if (!pinned) setOpen(true);
    autoOpened.current = false;
  };

  return {
    state,
    tab,
    width,
    attention: panel !== undefined && isSidePanel(panel) && isAutoOpenPhase(phase) ? panel : undefined,
    choose: (chosen) => {
      clearTimer();
      setPeeking(false);
      autoOpened.current = false;
      if (isDocked && chosen === tab) {
        if (isPinned) setPinned(false);
        setOpen(false);
        return;
      }
      setTab(chosen);
      setOpen(true);
    },
    hover: (hovered) => {
      if (isDocked) return;
      clearTimer();
      if (isPeeking) {
        setTab(hovered);
        return;
      }
      timer.current = setTimeout(() => {
        setTab(hovered);
        setPeeking(true);
      }, PEEK_OPEN_DELAY_MS);
    },
    stay: clearTimer,
    leave: () => {
      clearTimer();
      if (isDocked) return;
      timer.current = setTimeout(() => setPeeking(false), PEEK_CLOSE_DELAY_MS);
    },
    close: () => {
      clearTimer();
      setPeeking(false);
      autoOpened.current = false;
      if (isPinned) {
        setPinnedState(false);
        store(SIDEBAR_PINNED_STORAGE_KEY, "false");
      }
      setOpen(false);
    },
    setPinned,
    setWidth: (next, remember) => {
      const clamped = clampSideBarWidth(next);
      setWidthState(clamped);
      if (remember) store(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
    },
  };
}

/** Whether the user is typing in a field inside `element`. */
function isTyping(element: HTMLElement): boolean {
  const active = document.activeElement;
  return (
    active instanceof HTMLElement &&
    element.contains(active) &&
    (active.matches("input, textarea, select") || active.isContentEditable)
  );
}

/**
 * The plan, the chunk's description, the quiz and the manual tests, in a sidebar on the right that leaves the middle
 * to the code. Hovering a tab slides it out over the code; clicking a tab keeps it open in its own column; the pin
 * keeps it open for good, as the fixed layout did.
 */
export function SideBar({ sidebar }: { sidebar: SideBarController }) {
  const { state, tab, width, attention } = sidebar;
  const drawerId = useId();
  const isHovered = useRef(false);
  const isShown = state !== "closed";
  const isDocked = state === "open" || state === "pinned";

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    let latest = startWidth;
    const move = (moveEvent: PointerEvent) => {
      latest = clampSideBarWidth(startWidth - (moveEvent.clientX - startX));
      sidebar.setWidth(latest, false);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      document.body.classList.remove("is-resizing");
      sidebar.setWidth(latest, true);
    };
    document.body.classList.add("is-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  return (
    <aside
      className="sidebar"
      data-state={state}
      aria-label="Sidebar"
      onMouseEnter={() => {
        isHovered.current = true;
        sidebar.stay();
      }}
      onMouseLeave={(event) => {
        isHovered.current = false;
        // Someone typing in a peeking sidebar (a quiz answer, a note) keeps it out until they click elsewhere.
        if (!isTyping(event.currentTarget)) sidebar.leave();
      }}
      onBlur={(event) => {
        if (!isHovered.current && !event.currentTarget.contains(event.relatedTarget as Node | null)) sidebar.leave();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && state === "peek") sidebar.close();
      }}
    >
      <div
        className="sidebar-drawer"
        id={drawerId}
        style={{ width }}
        aria-hidden={!isShown}
        inert={!isShown}
        onFocus={sidebar.stay}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter has no native element; it is a focusable separator. */}
        <div
          className="sidebar-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the sidebar"
          aria-valuenow={width}
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={SIDEBAR_MAX_WIDTH}
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") sidebar.setWidth(width + 24, true);
            if (event.key === "ArrowRight") sidebar.setWidth(width - 24, true);
          }}
        />
        <div className="sidebar-header">
          <h2>{PANEL_TITLES[tab]}</h2>
          <button
            type="button"
            className="ghost icon-button"
            aria-pressed={state === "pinned"}
            title={state === "pinned" ? "Stop keeping the sidebar open" : "Keep the sidebar open"}
            aria-label="Keep the sidebar open"
            onClick={() => sidebar.setPinned(state !== "pinned")}
          >
            <Pin size={14} />
          </button>
          <button
            type="button"
            className="ghost icon-button"
            title="Close the sidebar"
            aria-label="Close the sidebar"
            onClick={sidebar.close}
          >
            <Close size={14} />
          </button>
        </div>
        {SIDE_PANEL_IDS.map((id) => {
          const Panel = PANELS[id];
          return (
            <section key={id} className="sidebar-panel" aria-label={PANEL_TITLES[id]} hidden={id !== tab}>
              <Panel />
            </section>
          );
        })}
      </div>
      <nav className="sidebar-rail" aria-label="Sidebar panels">
        {SIDE_PANEL_IDS.map((id) => (
          <button
            key={id}
            type="button"
            className="sidebar-tab"
            aria-controls={drawerId}
            aria-pressed={isShown && id === tab}
            data-attention={attention === id ? "true" : undefined}
            title={isDocked && id === tab ? `Close ${PANEL_TITLES[id]}` : `Open ${PANEL_TITLES[id]}`}
            onMouseEnter={() => sidebar.hover(id)}
            onClick={() => sidebar.choose(id)}
          >
            <span>{PANEL_TITLES[id]}</span>
          </button>
        ))}
      </nav>
    </aside>
  );
}
