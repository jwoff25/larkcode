import type { ITheme } from "@xterm/xterm";
import type { ColorScheme } from "../highlight.js";
import type { TerminalScreen } from "./terminal-connection.js";

/** The xterm.js terminal in the panel, with what the panel needs from it. */
export interface XtermScreen extends TerminalScreen {
  /** Listens for what the user types or pastes. Returns a function that stops listening. */
  onInput(listener: (data: string) => void): () => void;
  /** Sizes the terminal to its element; true when the number of rows or columns changed. */
  fit(): boolean;
  focus(): void;
  setScheme(scheme: ColorScheme): void;
  /** The text the user selected with the mouse, or "" for none. */
  getSelection(): string;
  /** Listens for the selection changing (made, grown, cleared). Returns a function that stops listening. */
  onSelectionChange(listener: () => void): () => void;
  dispose(): void;
}

/** Terminal colours that sit on the app's light and dark backgrounds (`--bg-elevated` in styles.css). */
export const TERMINAL_THEMES: Readonly<Record<ColorScheme, ITheme>> = {
  light: {
    background: "#ffffff",
    foreground: "#1d1c1a",
    cursor: "#1d1c1a",
    cursorAccent: "#ffffff",
    selectionBackground: "#fff0a8",
    black: "#1d1c1a",
    red: "#b3261e",
    green: "#2f7d3f",
    yellow: "#8a6500",
    blue: "#2f6db5",
    magenta: "#8a4fb8",
    cyan: "#1f7a85",
    white: "#6e6a63",
    brightBlack: "#9a958c",
    brightRed: "#d0453a",
    brightGreen: "#3b9a50",
    brightYellow: "#a88000",
    brightBlue: "#4a86cf",
    brightMagenta: "#a46bd0",
    brightCyan: "#2e95a1",
    brightWhite: "#3a3833",
  },
  dark: {
    background: "#262422",
    foreground: "#ecebe6",
    cursor: "#ffd400",
    cursorAccent: "#262422",
    selectionBackground: "#5c4d12",
    black: "#3a3833",
    red: "#f07a6e",
    green: "#7fc48c",
    yellow: "#ffd400",
    blue: "#7fa7d9",
    magenta: "#c3a2e6",
    cyan: "#73c2cc",
    white: "#ebe8e1",
    brightBlack: "#9a958c",
    brightRed: "#ff9d93",
    brightGreen: "#a1dcac",
    brightYellow: "#ffe466",
    brightBlue: "#a5c3ea",
    brightMagenta: "#d9c2f1",
    brightCyan: "#9ad8df",
    brightWhite: "#ffffff",
  },
};

/**
 * True for Ctrl+` (toggle the panel) and Ctrl+Shift+` (new terminal), which belong to the app's menu and so must not
 * be typed into the shell. The key code matches both, whatever character Shift makes on the layout.
 */
export function isToggleShortcut(event: Pick<KeyboardEvent, "ctrlKey" | "key" | "code">): boolean {
  return event.ctrlKey && (event.key === "`" || event.code === "Backquote");
}

/**
 * Whether xterm.js should turn a key press into input for the shell, or leave it to the browser and the app's menu.
 * Ctrl+` always goes to the menu. On Windows and Linux, where Ctrl is also the copy and paste key, Ctrl+V pastes
 * (as Ctrl+Shift+V does) and Ctrl+C copies when text is selected, and only interrupts the command otherwise. On
 * macOS those are Cmd shortcuts, which xterm.js already leaves alone, so Ctrl+C and Ctrl+V reach the shell.
 */
export function shouldTypeKey(
  event: Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey" | "key" | "code">,
  context: { isMac: boolean; hasSelection: boolean },
): boolean {
  if (isToggleShortcut(event)) return false;
  if (context.isMac || !event.ctrlKey || event.altKey || event.metaKey) return true;
  const key = event.key.toLowerCase();
  if (key === "v") return false;
  if (key === "c") return !(event.shiftKey || context.hasSelection);
  return true;
}

/** Opens an xterm.js terminal in `element`. xterm.js loads here, the first time the panel opens. */
export async function createXtermScreen(element: HTMLElement, scheme: ColorScheme): Promise<XtermScreen> {
  const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
  const fontFamily = getComputedStyle(element).getPropertyValue("--mono").trim() || "monospace";
  const terminal = new Terminal({
    fontFamily,
    fontSize: 12.5,
    lineHeight: 1.1,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: false,
    theme: TERMINAL_THEMES[scheme],
    // Option+key types the shell's Meta shortcuts (word jumps), as in Terminal.app with "Use Option as Meta".
    macOptionIsMeta: true,
  });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  const isMac = /Mac/.test(navigator.userAgent);
  terminal.attachCustomKeyEventHandler((event) => {
    const shouldType = shouldTypeKey(event, { isMac, hasSelection: terminal.hasSelection() });
    // The browser has no copy shortcut with Shift; copy the selection the way the Edit menu does.
    if (!shouldType && event.type === "keydown" && event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "c")
      document.execCommand("copy");
    return shouldType;
  });
  terminal.open(element);
  return {
    get cols() {
      return terminal.cols;
    },
    get rows() {
      return terminal.rows;
    },
    write: (data) => terminal.write(data),
    reset: () => terminal.reset(),
    onInput(listener) {
      const subscription = terminal.onData(listener);
      return () => subscription.dispose();
    },
    fit() {
      const before = `${terminal.cols}x${terminal.rows}`;
      fitAddon.fit();
      return `${terminal.cols}x${terminal.rows}` !== before;
    },
    focus: () => terminal.focus(),
    setScheme(next) {
      terminal.options.theme = TERMINAL_THEMES[next];
    },
    getSelection: () => terminal.getSelection(),
    onSelectionChange(listener) {
      const subscription = terminal.onSelectionChange(listener);
      return () => subscription.dispose();
    },
    dispose: () => terminal.dispose(),
  };
}
