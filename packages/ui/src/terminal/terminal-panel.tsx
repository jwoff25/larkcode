import { t } from "@larkcode/i18n";
import { TERMINAL_LIMIT } from "@larkcode/rpc";
import type { TerminalSelection } from "@larkcode/schema";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { ColorScheme } from "../highlight.js";
import { Close, Plus, Question, Restart, TerminalIcon, Trash } from "../icons.js";
import type { TerminalClient, TerminalConnection, TerminalStatus } from "./terminal-connection.js";
import { terminalSelection } from "./terminal-selection.js";
import { TerminalTab } from "./terminal-tab.js";

/** Where the window remembers how tall the user made the terminal. */
export const TERMINAL_HEIGHT_STORAGE_KEY = "larkcode.terminalHeight";
/** Also the panel's `min-height` in styles.css, so a short window shrinks it only this far. */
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

export function statusText(status: TerminalStatus): string {
  switch (status.kind) {
    case "starting":
      return t`Starting…`;
    case "running":
      return shellName(status.shell);
    case "ended":
      return status.exitCode === -1 ? t`Ended` : t`Exited (${status.exitCode})`;
    case "failed":
      return t`Not running`;
  }
}

/** One terminal tab: `key` names it in the page; `attachTo` is the running shell it showed before a reload. */
type Tab = { key: number; attachTo?: string };

/** The tab to select when the tab at `index` closes: the one after it, or the one before if it was last. */
export function neighbourAfterClose<T>(tabs: readonly T[], index: number): T | undefined {
  return tabs[index + 1] ?? tabs[index - 1];
}

type Props = {
  client: TerminalClient;
  /** False hides the panel; its shells and screens are kept, so opening it again shows them as they were. */
  isOpen: boolean;
  onClose: () => void;
  scheme: ColorScheme;
  /** Counts New Terminal commands: each one after the panel mounted (and one before) opens a tab. */
  newTabRequests: number;
  /** Asks LarkCode about output the user selected in a terminal. */
  onAsk: (selection: TerminalSelection) => void;
};

/**
 * The terminal panel under the workspace: tabs of shells in the project's folder, shown with xterm.js. It is mounted
 * the first time it opens and stays mounted while hidden, so the shells and their scrollback survive closing the
 * panel. After a reload it reattaches to the shells still running; closing the last tab hides the panel.
 */
export function TerminalPanel({ client, isOpen, onClose, scheme, newTabRequests, onAsk }: Props) {
  const idPrefix = useId();
  /** Undefined while the panel asks which shells are already running. */
  const [tabs, setTabs] = useState<Tab[] | undefined>(undefined);
  const [activeKey, setActiveKey] = useState<number | undefined>(undefined);
  const [statuses, setStatuses] = useState<ReadonlyMap<number, TerminalStatus>>(new Map());
  const [height, setHeight] = useState(readTerminalHeight);
  const connections = useRef(new Map<number, TerminalConnection>());
  const [connectedKeys, setConnectedKeys] = useState<ReadonlySet<number>>(new Set());
  /** The text selected in each tab that has a selection. */
  const [selections, setSelections] = useState<ReadonlyMap<number, string>>(new Map());
  const nextKey = useRef(1);
  const handledRequests = useRef(0);
  const tabRefs = useRef(new Map<number, HTMLButtonElement>());

  useEffect(() => {
    let isCurrent = true;
    client.call("terminal.list", {}).then(
      (running) => {
        if (!isCurrent) return;
        const restored = running.map(({ terminalId }) => ({ key: nextKey.current++, attachTo: terminalId }));
        setTabs(restored);
        setActiveKey(restored[0]?.key);
      },
      (err: unknown) => {
        // A host that can't list its shells can still start one.
        console.warn("LarkCode: couldn't list the running terminals", err);
        if (isCurrent) setTabs([]);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [client]);

  const addTab = useCallback(() => {
    const key = nextKey.current++;
    setTabs((current) => (current === undefined || current.length >= TERMINAL_LIMIT ? current : [...current, { key }]));
    setActiveKey(key);
  }, []);

  // A New Terminal command opens a tab, and so does showing a panel that has none (its first opening included).
  useEffect(() => {
    if (tabs === undefined) return;
    const isRequested = newTabRequests !== handledRequests.current;
    handledRequests.current = newTabRequests;
    if ((isRequested && tabs.length < TERMINAL_LIMIT) || (isOpen && tabs.length === 0)) addTab();
  }, [tabs, isOpen, newTabRequests, addTab]);

  const closeTab = (key: number) => {
    if (!tabs) return;
    connections.current.get(key)?.close();
    const index = tabs.findIndex((tab) => tab.key === key);
    const remaining = tabs.filter((tab) => tab.key !== key);
    setTabs(remaining);
    setStatuses((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    setSelections((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    if (activeKey === key) setActiveKey(neighbourAfterClose(tabs, index)?.key);
    if (remaining.length === 0) onClose();
  };

  const selectTab = (key: number) => {
    setActiveKey(key);
    tabRefs.current.get(key)?.focus();
  };

  /** Arrow keys, Home and End move between tabs, as in any tab list. */
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!tabs || tabs.length === 0) return;
    const last = tabs.length - 1;
    const target =
      event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : undefined;
    const tab = target === undefined ? undefined : tabs[target];
    if (!tab) return;
    event.preventDefault();
    selectTab(tab.key);
  };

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

  const activeStatus: TerminalStatus = (activeKey !== undefined ? statuses.get(activeKey) : undefined) ?? {
    kind: "starting",
  };
  const activeConnection = activeKey !== undefined ? connections.current.get(activeKey) : undefined;
  const isActiveConnected = activeKey !== undefined && connectedKeys.has(activeKey);
  /** Asks about `text`, selected in the tab `key`, naming the tab by its number and its shell. */
  const askAbout = (key: number, text: string) => {
    if (!tabs) return;
    const number = tabs.findIndex((tab) => tab.key === key) + 1;
    const status = statuses.get(key);
    const selection = terminalSelection(text, number, status?.kind === "running" ? shellName(status.shell) : undefined);
    if (selection) onAsk(selection);
  };
  const activeSelection = activeKey !== undefined ? (selections.get(activeKey) ?? "") : "";
  const tabId = (key: number) => `${idPrefix}-tab-${key}`;
  const screenId = (key: number) => `${idPrefix}-screen-${key}`;
  return (
    <section className="terminal-panel" aria-label={t`Terminal`} hidden={!isOpen} style={{ height }}>
      {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter has no native element; it is a focusable separator. */}
      <div
        className="row-splitter"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t`Resize the terminal`}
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
        <div className="terminal-tabs" role="tablist" aria-label={t`Terminals`}>
          {(tabs ?? []).map((tab, index) => {
            const isActive = tab.key === activeKey;
            const status = statuses.get(tab.key) ?? { kind: "starting" };
            const number = index + 1;
            return (
              <div key={tab.key} className="terminal-tab" data-active={isActive || undefined} role="presentation">
                <button
                  type="button"
                  role="tab"
                  id={tabId(tab.key)}
                  aria-selected={isActive}
                  aria-controls={screenId(tab.key)}
                  tabIndex={isActive ? 0 : -1}
                  className="terminal-tab-button"
                  ref={(element) => {
                    if (element) tabRefs.current.set(tab.key, element);
                    else tabRefs.current.delete(tab.key);
                  }}
                  onClick={() => setActiveKey(tab.key)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  title={t`Terminal ${number}`}
                >
                  <TerminalIcon size={13} />
                  <span className="terminal-tab-number">{number}</span>
                  <span className="terminal-status">{statusText(status)}</span>
                </button>
                <button
                  type="button"
                  className="ghost icon-button terminal-tab-close"
                  onClick={() => closeTab(tab.key)}
                  title={t`Close this terminal and end its shell`}
                  aria-label={t`Close terminal ${number}`}
                >
                  <Close size={12} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="terminal-actions">
          {activeKey !== undefined && activeSelection.trim() !== "" ? (
            <button
              type="button"
              className="ghost terminal-ask"
              onClick={() => askAbout(activeKey, activeSelection)}
              title={t`Ask LarkCode about the selected output (or right-click it)`}
            >
              <Question size={13} />
              {t`Ask LarkCode`}
            </button>
          ) : null}
          <button
            type="button"
            className="ghost icon-button"
            onClick={addTab}
            disabled={tabs === undefined || tabs.length >= TERMINAL_LIMIT}
            title={
              tabs !== undefined && tabs.length >= TERMINAL_LIMIT
                ? t`${TERMINAL_LIMIT} terminals are open, the most a window runs`
                : t`Open another terminal (Ctrl+Shift+\`)`
            }
            aria-label={t`New terminal`}
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className="ghost icon-button"
            onClick={() => activeConnection?.restart()}
            disabled={activeStatus.kind === "starting" || !isActiveConnected}
            title={t`Start a new shell in this tab`}
            aria-label={t`Restart the terminal`}
          >
            <Restart size={14} />
          </button>
          <button
            type="button"
            className="ghost icon-button"
            onClick={() => activeConnection?.kill()}
            disabled={activeStatus.kind !== "running"}
            title={t`End this tab's shell and what it runs`}
            aria-label={t`Kill the terminal`}
          >
            <Trash size={14} />
          </button>
          <button
            type="button"
            className="ghost icon-button"
            onClick={onClose}
            title={t`Hide the terminal (Ctrl+\`)`}
            aria-label={t`Hide the terminal`}
          >
            <Close size={14} />
          </button>
        </div>
      </div>
      {activeStatus.kind === "failed" ? (
        <p className="terminal-error" role="alert">
          {activeStatus.message}
        </p>
      ) : null}
      {(tabs ?? []).map((tab) => (
        <TerminalTab
          key={tab.key}
          id={screenId(tab.key)}
          labelledBy={tabId(tab.key)}
          client={client}
          attachTo={tab.attachTo}
          isActive={tab.key === activeKey}
          isPanelOpen={isOpen}
          scheme={scheme}
          onStatus={(status) =>
            setStatuses((current) => {
              const next = new Map(current);
              next.set(tab.key, status);
              return next;
            })
          }
          onSelection={(text) =>
            setSelections((current) => {
              if ((current.get(tab.key) ?? "") === text) return current;
              const next = new Map(current);
              if (text === "") next.delete(tab.key);
              else next.set(tab.key, text);
              return next;
            })
          }
          onAsk={(text) => askAbout(tab.key, text)}
          onConnection={(connection) => {
            if (connection) connections.current.set(tab.key, connection);
            else connections.current.delete(tab.key);
            setConnectedKeys((current) => {
              const next = new Set(current);
              if (connection) next.add(tab.key);
              else next.delete(tab.key);
              return next;
            });
          }}
        />
      ))}
    </section>
  );
}
