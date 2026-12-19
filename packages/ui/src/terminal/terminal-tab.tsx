import { useEffect, useRef, useState } from "react";
import type { ColorScheme } from "../highlight.js";
import {
  connectTerminal,
  type TerminalClient,
  type TerminalConnection,
  type TerminalStatus,
} from "./terminal-connection.js";
import { TerminalMenu, type TerminalMenuPlace } from "./terminal-menu.js";
import { createXtermScreen, type XtermScreen } from "./xterm-screen.js";

type Props = {
  client: TerminalClient;
  /** The running shell this tab shows after a reload, from `terminal.list`; left out, the tab starts a new shell. */
  attachTo: string | undefined;
  /** True for the selected tab; the others are hidden. */
  isActive: boolean;
  /** False while the whole panel is hidden. */
  isPanelOpen: boolean;
  scheme: ColorScheme;
  /** The id of the tab that names this screen, for screen readers. */
  labelledBy: string;
  id: string;
  onStatus: (status: TerminalStatus) => void;
  /** Hands the panel the tab's connection once its screen is ready, and undefined once it is gone. */
  onConnection: (connection: TerminalConnection | undefined) => void;
  /** Tells the panel the text now selected in this tab, or "" once nothing is. */
  onSelection: (text: string) => void;
  /** Asks LarkCode about `text`, output the user selected in this tab. */
  onAsk: (text: string) => void;
};

/**
 * One terminal tab's screen: an xterm.js terminal connected to its own shell. It stays mounted while another tab is
 * on show, so its shell and scrollback are kept.
 */
export function TerminalTab(props: Props) {
  const {
    client,
    attachTo,
    isActive,
    isPanelOpen,
    scheme,
    labelledBy,
    id,
    onStatus,
    onConnection,
    onSelection,
    onAsk,
  } = props;
  /** Where the right-click menu is open, and the text selected when it opened; undefined while it is closed. */
  const [menu, setMenu] = useState<(TerminalMenuPlace & { text: string }) | undefined>(undefined);
  // The tab on show in an open panel is sized to its element and takes the focus.
  const isShowing = isActive && isPanelOpen;
  const hostRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<XtermScreen | undefined>(undefined);
  const connectionRef = useRef<TerminalConnection | undefined>(undefined);
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;
  const isShowingRef = useRef(isShowing);
  isShowingRef.current = isShowing;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onConnectionRef = useRef(onConnection);
  onConnectionRef.current = onConnection;
  const onSelectionRef = useRef(onSelection);
  onSelectionRef.current = onSelection;
  // The shell to attach to is fixed when the tab mounts; a tab never moves to another shell.
  const attachToRef = useRef(attachTo);

  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;
    let isCurrent = true;
    let stopInput: (() => void) | undefined;
    let stopSelection: (() => void) | undefined;
    let observer: ResizeObserver | undefined;
    const reportStatus = (status: TerminalStatus) => onStatusRef.current(status);
    createXtermScreen(element, schemeRef.current).then(
      (screen) => {
        if (!isCurrent) {
          screen.dispose();
          return;
        }
        screenRef.current = screen;
        screen.fit();
        const connection = connectTerminal({ client, screen, onStatus: reportStatus, attachTo: attachToRef.current });
        connectionRef.current = connection;
        onConnectionRef.current(connection);
        stopInput = screen.onInput((data) => connection.input(data));
        stopSelection = screen.onSelectionChange(() => onSelectionRef.current(screen.getSelection()));
        observer = new ResizeObserver(() => {
          // A hidden panel or tab has no size; fitting it then would shrink the shell to nothing.
          if (element.offsetParent === null) return;
          if (screen.fit()) connection.resize();
        });
        observer.observe(element);
        if (isShowingRef.current) screen.focus();
      },
      (err: unknown) => {
        if (isCurrent) reportStatus({ kind: "failed", message: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => {
      isCurrent = false;
      observer?.disconnect();
      stopInput?.();
      stopSelection?.();
      connectionRef.current?.dispose();
      connectionRef.current = undefined;
      onConnectionRef.current(undefined);
      screenRef.current?.dispose();
      screenRef.current = undefined;
    };
  }, [client]);

  useEffect(() => {
    screenRef.current?.setScheme(scheme);
  }, [scheme]);

  useEffect(() => {
    if (!isShowing) return;
    const screen = screenRef.current;
    if (!screen) return;
    if (screen.fit()) connectionRef.current?.resize();
    screen.focus();
  }, [isShowing]);

  // A hidden tab or panel closes its menu.
  if (menu && !isShowing) setMenu(undefined);

  const closeMenu = (refocus: boolean) => {
    setMenu(undefined);
    if (refocus) screenRef.current?.focus();
  };

  return (
    <>
      <div
        className="terminal-screen"
        role="tabpanel"
        id={id}
        aria-labelledby={labelledBy}
        hidden={!isActive}
        ref={hostRef}
        onContextMenu={(event) => {
          const screen = screenRef.current;
          if (!screen) return;
          // xterm.js has already handled the click (on macOS it selects the word under the pointer when the click
          // is outside the selection), so the selection read here is the one the menu acts on.
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY, text: screen.getSelection() });
        }}
      />
      {menu ? (
        <TerminalMenu
          place={menu}
          hasSelection={menu.text.trim() !== ""}
          onAsk={() => {
            closeMenu(false);
            onAsk(menu.text);
          }}
          onCopy={() => {
            closeMenu(true);
            void copyText(menu.text);
          }}
          onClose={() => closeMenu(true)}
        />
      ) : null}
    </>
  );
}

/** Puts `text` on the clipboard, the way the Edit menu's Copy would. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    console.warn("LarkCode: couldn't copy the terminal selection", err);
  }
}
