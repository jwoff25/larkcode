import { t, textOf } from "@larkcode/i18n";
import type { HarnessView, SessionView } from "@larkcode/rpc";
import { MODE_LABELS } from "@larkcode/schema";
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useState } from "react";
import { BirdLogo } from "./bird-logo.js";
import { ChatPanel } from "./chat/chat-panel.js";
import { DockLayout, focusMomentFor, focusPanelFor, planViewFor, useDockController } from "./dock-layout.js";
import type { ColorScheme } from "./highlight.js";
import { Gear, Key, TerminalIcon } from "./icons.js";
import { LayoutMenu } from "./layout-menu.js";
import { showPanel } from "./layout-presets.js";
import { useSessionContext } from "./session-context.js";
import { StageBar } from "./stage-bar.js";
import type { TerminalClient } from "./terminal/terminal-connection.js";
import { TerminalPanel } from "./terminal/terminal-panel.js";
import { type PlanView, useNotesMode, type WorkspaceNav, WorkspaceNavContext } from "./workspace-nav.js";

type Props = {
  view: SessionView;
  harness: HarnessView;
  scheme: ColorScheme;
  isRejecting: boolean;
  setRejecting: (isRejecting: boolean) => void;
  discardEdits: boolean;
  setDiscardEdits: (discardEdits: boolean) => void;
  onOpenApiKeys: () => void;
  onOpenSettings: () => void;
  terminal: {
    client: TerminalClient;
    /** Whether the terminal panel shows; undefined before it was first opened in this project. */
    isOpen: boolean | undefined;
    onToggle: () => void;
    /** Counts New Terminal commands in this project; each opens a terminal tab. */
    newTabRequests: number;
  };
};

/** Where the window remembers how wide the user made the chat. */
export const CHAT_WIDTH_STORAGE_KEY = "larkcode.chatWidth";
export const CHAT_MIN_WIDTH = 320;
export const CHAT_MAX_WIDTH = 760;
const CHAT_DEFAULT_WIDTH = 420;

/** `width` kept between the chat's limits. */
export function clampChatWidth(width: number): number {
  return Math.round(Math.min(CHAT_MAX_WIDTH, Math.max(CHAT_MIN_WIDTH, width)));
}

function readChatWidth(): number {
  try {
    const saved = Number(localStorage.getItem(CHAT_WIDTH_STORAGE_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampChatWidth(saved) : CHAT_DEFAULT_WIDTH;
  } catch {
    return CHAT_DEFAULT_WIDTH;
  }
}

/**
 * A set-up project: a header with the session's steps, the chat on the left, and on the right one row of tabs in
 * working order (Changes, Quiz, Manual tests, Plan, Code, History, Review), dockable if the user wants a split.
 */
export function Workspace({ view, harness, scheme, onOpenApiKeys, onOpenSettings, terminal, ...decision }: Props) {
  const { controls, askAboutCode } = useSessionContext();
  const focus = useMemo(() => focusMomentFor(harness), [harness]);
  const needed = focus?.panel ?? focusPanelFor(harness.phase);
  const dock = useDockController(harness.layout, view.projectRoot, needed, controls.showNotice);
  const [chatWidth, setChatWidth] = useState(readChatWidth);
  const [notesMode, setNotesMode] = useNotesMode();
  const [planView, setPlanView] = useState<PlanView>(() => planViewFor(harness.phase));
  // When the HLD or the LLD is ready for review, Plan shows that one, whichever the user looked at last.
  const focusPanel = focus?.panel;
  const focusKey = focus?.key;
  const phase = harness.phase;
  useEffect(() => {
    if (focusPanel === "plan" && focusKey !== undefined) setPlanView(planViewFor(phase));
  }, [focusPanel, focusKey, phase]);
  const nav: WorkspaceNav = {
    notesMode,
    setNotesMode,
    planView,
    setPlanView,
    show: (panel, view) => {
      if (view) setPlanView(view);
      if (dock.api) showPanel(dock.api, panel);
    },
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = chatWidth;
    let latest = startWidth;
    const move = (moveEvent: PointerEvent) => {
      latest = clampChatWidth(startWidth + moveEvent.clientX - startX);
      setChatWidth(latest);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      document.body.classList.remove("is-resizing");
      try {
        localStorage.setItem(CHAT_WIDTH_STORAGE_KEY, String(latest));
      } catch (err) {
        console.warn("LarkCode: couldn't remember the chat width", err);
      }
    };
    document.body.classList.add("is-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  const nudge = (delta: number) => {
    const next = clampChatWidth(chatWidth + delta);
    setChatWidth(next);
    try {
      localStorage.setItem(CHAT_WIDTH_STORAGE_KEY, String(next));
    } catch (err) {
      console.warn("LarkCode: couldn't remember the chat width", err);
    }
  };

  return (
    <WorkspaceNavContext.Provider value={nav}>
      <main className="workspace">
        <header className="header">
          <div className="header-project">
            <BirdLogo size={22} className="header-logo" />
            <h1>{view.projectName}</h1>
            <span className="header-path" title={view.projectRoot}>
              {view.projectRoot}
            </span>
          </div>
          <div className="header-status">
            {harness.request || harness.plan.chunks.length > 0 ? <StageBar harness={harness} /> : null}
            <span className="badge">{textOf(MODE_LABELS[harness.mode])}</span>
          </div>
          <div className="header-actions">
            <LayoutMenu view={view} harness={harness} dock={dock} />
            <button
              type="button"
              className="ghost"
              aria-pressed={terminal.isOpen === true}
              onClick={terminal.onToggle}
              title={t`Show or hide the terminal (Ctrl+\`)`}
            >
              <TerminalIcon size={14} />
              {t`Terminal`}
            </button>
            <button type="button" className="ghost" onClick={onOpenSettings}>
              <Gear size={14} />
              {t`Settings…`}
            </button>
            <button type="button" className="ghost" onClick={onOpenApiKeys}>
              <Key size={14} />
              {t`API keys…`}
            </button>
          </div>
        </header>
        <div className="workspace-body" style={{ gridTemplateColumns: `${chatWidth}px 0 minmax(0, 1fr)` }}>
          <ChatPanel projectName={view.projectName} projectRoot={view.projectRoot} harness={harness} {...decision} />
          {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter has no native element; it is a focusable separator. */}
          <div
            className="splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label={t`Resize the chat`}
            aria-valuenow={chatWidth}
            aria-valuemin={CHAT_MIN_WIDTH}
            aria-valuemax={CHAT_MAX_WIDTH}
            tabIndex={0}
            onPointerDown={startResize}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") nudge(-24);
              if (event.key === "ArrowRight") nudge(24);
            }}
          />
          <DockLayout scheme={scheme} focus={focus} dock={dock} />
        </div>
        {terminal.isOpen === undefined ? null : (
          <TerminalPanel
            key={view.projectRoot}
            client={terminal.client}
            isOpen={terminal.isOpen}
            onClose={terminal.onToggle}
            scheme={scheme}
            newTabRequests={terminal.newTabRequests}
            onAsk={askAboutCode}
          />
        )}
      </main>
    </WorkspaceNavContext.Provider>
  );
}
