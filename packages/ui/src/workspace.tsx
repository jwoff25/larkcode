import type { HarnessView, SessionView } from "@larkcode/rpc";
import { type PointerEvent as ReactPointerEvent, useMemo, useState } from "react";
import { BirdLogo } from "./bird-logo.js";
import { ChatPanel } from "./chat/chat-panel.js";
import { DockLayout, focusMomentFor, useDockController } from "./dock-layout.js";
import type { ColorScheme } from "./highlight.js";
import { Gear, Key, TerminalIcon } from "./icons.js";
import { LayoutMenu } from "./layout-menu.js";
import { useSessionContext } from "./session-context.js";
import { SideBar, useSideBar } from "./side-bar.js";
import type { TerminalClient } from "./terminal/terminal-connection.js";
import { TerminalPanel } from "./terminal/terminal-panel.js";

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
 * A set-up project: a slim header, the chat on the left, the dockable code panels in the middle and the sliding
 * sidebar (plan, description, quiz, manual tests) on the right.
 */
export function Workspace({ view, harness, scheme, onOpenApiKeys, onOpenSettings, terminal, ...decision }: Props) {
  const { controls } = useSessionContext();
  const dock = useDockController(harness.layout, view.projectRoot, harness.phase, controls.showNotice);
  const focus = useMemo(() => focusMomentFor(harness), [harness]);
  const sidebar = useSideBar(harness.phase, focus);
  const [chatWidth, setChatWidth] = useState(readChatWidth);
  const index = harness.plan.chunks.findIndex((chunk) => chunk.id === harness.chunkId);
  const approved = harness.plan.chunks.filter((chunk) => chunk.status === "approved").length;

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
          {harness.plan.chunks.length > 0 ? (
            <span className="progress-pill" title={`${approved} of ${harness.plan.chunks.length} chunks approved`}>
              <span className="progress-track" aria-hidden="true">
                <span
                  className="progress-fill"
                  style={{ width: `${Math.round((approved / harness.plan.chunks.length) * 100)}%` }}
                />
              </span>
              {index >= 0
                ? `Chunk ${index + 1} of ${harness.plan.chunks.length}`
                : `${approved} of ${harness.plan.chunks.length} approved`}
            </span>
          ) : null}
          <span className="badge">{harness.mode}</span>
        </div>
        <div className="header-actions">
          <LayoutMenu view={view} harness={harness} dock={dock} />
          <button
            type="button"
            className="ghost"
            aria-pressed={terminal.isOpen === true}
            onClick={terminal.onToggle}
            title="Show or hide the terminal (Ctrl+`)"
          >
            <TerminalIcon size={14} />
            Terminal
          </button>
          <button type="button" className="ghost" onClick={onOpenSettings}>
            <Gear size={14} />
            Settings…
          </button>
          <button type="button" className="ghost" onClick={onOpenApiKeys}>
            <Key size={14} />
            API keys…
          </button>
        </div>
      </header>
      <div className="workspace-body" style={{ gridTemplateColumns: `${chatWidth}px 0 minmax(0, 1fr) auto` }}>
        <ChatPanel projectName={view.projectName} harness={harness} {...decision} />
        {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter has no native element; it is a focusable separator. */}
        <div
          className="splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the chat"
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
        <SideBar sidebar={sidebar} />
      </div>
      {terminal.isOpen === undefined ? null : (
        <TerminalPanel
          key={view.projectRoot}
          client={terminal.client}
          isOpen={terminal.isOpen}
          onClose={terminal.onToggle}
          scheme={scheme}
          newTabRequests={terminal.newTabRequests}
        />
      )}
    </main>
  );
}
