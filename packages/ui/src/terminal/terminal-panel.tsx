import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import type { ColorScheme } from "../highlight.js";
import { Close, Restart, TerminalIcon, Trash } from "../icons.js";
import {
  connectTerminal,
  type TerminalClient,
  type TerminalConnection,
  type TerminalStatus,
} from "./terminal-connection.js";
import { createXtermScreen, type XtermScreen } from "./xterm-screen.js";

/** Where the window remembers how tall the user made the terminal. */
export const TERMINAL_HEIGHT_STORAGE_KEY = "larkcode.terminalHeight";
export const TERMINAL_MIN_HEIGHT = 120;
export const TERMINAL_MAX_HEIGHT = 900;
const TERMINAL_DEFAULT_HEIGHT = 260;

/** `height` kept between the terminal's limits. */
export function clampTerminalHeight(height: number): number {
  return Math.round(Math.min(TERMINAL_MAX_HEIGHT, Math.max(TERMINAL_MIN_HEIGHT, height)));
}

function readTerminalHeight(): number {
  try {
    const saved = Number(localStorage.getItem(TERMINAL_HEIGHT_STORAGE_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampTerminalHeight(saved) : TERMINAL_DEFAULT_HEIGHT;
  } catch {
    return TERMINAL_DEFAULT_HEIGHT;
  }
}

function saveTerminalHeight(height: number): void {
  try {
    localStorage.setItem(TERMINAL_HEIGHT_STORAGE_KEY, String(height));
  } catch (err) {
    console.warn("LarkCode: couldn't remember the terminal height", err);
  }
}

/** The shell's program name without its folder, such as `zsh` for `/bin/zsh`. */
export function shellName(shell: string): string {
  return shell.split(/[\\/]/).at(-1) ?? shell;
}

function statusText(status: TerminalStatus): string {
  switch (status.kind) {
    case "starting":
      return "Starting…";
    case "running":
      return shellName(status.shell);
    case "ended":
      return status.exitCode === -1 ? "Ended" : `Exited (${status.exitCode})`;
    case "failed":
      return "Not running";
  }
}

type Props = {
  client: TerminalClient;
  /** False hides the panel; its shell and screen are kept, so opening it again shows them as they were. */
  isOpen: boolean;
  onClose: () => void;
  scheme: ColorScheme;
};

/**
 * The terminal panel under the workspace: a shell in the project's folder, shown with xterm.js. It is mounted the
 * first time it opens and stays mounted while hidden, so the shell and its scrollback survive closing the panel.
 */
export function TerminalPanel({ client, isOpen, onClose, scheme }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<XtermScreen | undefined>(undefined);
  const connectionRef = useRef<TerminalConnection | undefined>(undefined);
  const [status, setStatus] = useState<TerminalStatus>({ kind: "starting" });
  const [height, setHeight] = useState(readTerminalHeight);
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;

  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;
    let isCurrent = true;
    let stopInput: (() => void) | undefined;
    let observer: ResizeObserver | undefined;
    createXtermScreen(element, schemeRef.current).then(
      (screen) => {
        if (!isCurrent) {
          screen.dispose();
          return;
        }
        screenRef.current = screen;
        screen.fit();
        const connection = connectTerminal({ client, screen, onStatus: setStatus });
        connectionRef.current = connection;
        stopInput = screen.onInput((data) => connection.input(data));
        observer = new ResizeObserver(() => {
          // A hidden panel has no size; fitting it then would shrink the shell to nothing.
          if (element.offsetParent === null) return;
          if (screen.fit()) connection.resize();
        });
        observer.observe(element);
        screen.focus();
      },
      (err: unknown) => {
        if (isCurrent) setStatus({ kind: "failed", message: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => {
      isCurrent = false;
      observer?.disconnect();
      stopInput?.();
      connectionRef.current?.dispose();
      connectionRef.current = undefined;
      screenRef.current?.dispose();
      screenRef.current = undefined;
    };
  }, [client]);

  useEffect(() => {
    screenRef.current?.setScheme(scheme);
  }, [scheme]);

  useEffect(() => {
    if (!isOpen) return;
    const screen = screenRef.current;
    if (!screen) return;
    if (screen.fit()) connectionRef.current?.resize();
    screen.focus();
  }, [isOpen]);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    let latest = startHeight;
    const move = (moveEvent: PointerEvent) => {
      latest = clampTerminalHeight(startHeight - (moveEvent.clientY - startY));
      setHeight(latest);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      document.body.classList.remove("is-resizing-rows");
      saveTerminalHeight(latest);
    };
    document.body.classList.add("is-resizing-rows");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  const nudge = (delta: number) => {
    const next = clampTerminalHeight(height + delta);
    setHeight(next);
    saveTerminalHeight(next);
  };

  const isStarting = status.kind === "starting";
  return (
    <section className="terminal-panel" aria-label="Terminal" hidden={!isOpen} style={{ height }}>
      {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter has no native element; it is a focusable separator. */}
      <div
        className="row-splitter"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the terminal"
        aria-valuenow={height}
        aria-valuemin={TERMINAL_MIN_HEIGHT}
        aria-valuemax={TERMINAL_MAX_HEIGHT}
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp") nudge(24);
          if (event.key === "ArrowDown") nudge(-24);
        }}
      />
      <div className="terminal-toolbar">
        <span className="terminal-title">
          <TerminalIcon size={14} />
          Terminal
          <span className="terminal-status">{statusText(status)}</span>
        </span>
        <div className="terminal-actions">
          <button
            type="button"
            className="ghost icon-button"
            onClick={() => connectionRef.current?.restart()}
            disabled={isStarting || !connectionRef.current}
            title="Start a new shell"
            aria-label="Restart the terminal"
          >
            <Restart size={14} />
          </button>
          <button
            type="button"
            className="ghost icon-button"
            onClick={() => connectionRef.current?.kill()}
            disabled={status.kind !== "running"}
            title="End the shell and what it runs"
            aria-label="Kill the terminal"
          >
            <Trash size={14} />
          </button>
          <button
            type="button"
            className="ghost icon-button"
            onClick={onClose}
            title="Hide the terminal (Ctrl+`)"
            aria-label="Hide the terminal"
          >
            <Close size={14} />
          </button>
        </div>
      </div>
      {status.kind === "failed" ? (
        <p className="terminal-error" role="alert">
          {status.message}
        </p>
      ) : null}
      <div className="terminal-screen" ref={hostRef} />
    </section>
  );
}
