import { type MethodHandlers, TERMINAL_LIMIT } from "@larkcode/rpc";
import { MAX_CODE_SELECTION_CHARS } from "@larkcode/schema";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { placeMenu } from "./terminal/terminal-menu.js";
import {
  clampTerminalHeight,
  neighbourAfterClose,
  shellName,
  TERMINAL_HEIGHT_STORAGE_KEY,
} from "./terminal/terminal-panel.js";
import { EARLIER_OUTPUT_LEFT_OUT, terminalSelection } from "./terminal/terminal-selection.js";
import { isToggleShortcut, shouldTypeKey, type XtermScreen } from "./terminal/xterm-screen.js";
import { fakeSession, sessionView, userError } from "./test-fixtures.js";

/** The fake xterm.js screens the panel created, newest last. */
const screens: (XtermScreen & {
  typed: (data: string) => void;
  /** Selects `text` as a mouse drag would, or clears the selection with "". */
  select: (text: string) => void;
  text: string;
  disposed: boolean;
})[] = [];

// xterm.js needs a real browser (canvas, font measuring); the panel's logic is tested against a fake screen.
vi.mock("./terminal/xterm-screen.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./terminal/xterm-screen.js")>();
  return {
    ...actual,
    createXtermScreen: vi.fn(async () => {
      const listeners = new Set<(data: string) => void>();
      const selectionListeners = new Set<() => void>();
      let selection = "";
      const fake = {
        cols: 80,
        rows: 24,
        text: "",
        disposed: false,
        write(data: string) {
          fake.text += data;
        },
        reset() {
          fake.text = "";
        },
        onInput(listener: (data: string) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        fit: () => false,
        focus: () => {},
        setScheme: () => {},
        dispose() {
          fake.disposed = true;
        },
        typed(data: string) {
          for (const listener of listeners) listener(data);
        },
        getSelection: () => selection,
        onSelectionChange(listener: () => void) {
          selectionListeners.add(listener);
          return () => selectionListeners.delete(listener);
        },
        select(text: string) {
          selection = text;
          for (const listener of selectionListeners) listener();
        },
      };
      screens.push(fake);
      return fake;
    }),
  };
});

async function openWorkspace(overrides: Partial<MethodHandlers> = {}) {
  const view = sessionView();
  const session = fakeSession({
    ...overrides,
    "app.listRecentProjects": vi.fn(async () => [
      { path: view.projectRoot, name: view.projectName, openedAt: "2026-11-29T10:00:00.000Z" },
    ]),
    "app.openProject": vi.fn(async () => view),
  });
  render(<App client={session.client} />);
  fireEvent.click(await screen.findByRole("button", { name: /demo/ }));
  const toggle = await screen.findByRole("button", { name: "Terminal" });
  return { ...session, toggle };
}

const terminalRegion = () => screen.queryByRole("region", { name: "Terminal" });
/** The terminal tabs' screens, in tab order. */
const terminalScreens = () =>
  within(screen.getByLabelText("Terminal", { selector: "section" })).getAllByRole("tabpanel", { hidden: true });
/** The terminal's tabs (the workspace has tab lists of its own); works while the panel is hidden too. */
const terminalTabs = () =>
  within(screen.getByLabelText("Terminal", { selector: "section" })).queryAllByRole("tab", { hidden: true });

describe("the terminal panel", () => {
  it("starts no shell until the user opens it", async () => {
    const { handlers, toggle } = await openWorkspace();

    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(terminalRegion()).toBeNull();
    expect(handlers["terminal.open"]).not.toHaveBeenCalled();
  });

  it("opens from the header, runs a shell in the project and sends what is typed", async () => {
    const { handlers, server, toggle } = await openWorkspace();

    fireEvent.click(toggle);

    expect(await screen.findByRole("region", { name: "Terminal" })).toBeTruthy();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByText("zsh")).toBeTruthy();
    const xterm = screens.at(-1);
    xterm?.typed("pwd\r");
    server.notify("terminal.output", { terminalId: "terminal-1", data: "/work/demo\r\n" });
    await waitFor(() =>
      expect(handlers["terminal.write"]).toHaveBeenCalledWith({ terminalId: "terminal-1", data: "pwd\r" }),
    );
    await waitFor(() => expect(xterm?.text).toBe("/work/demo\r\n"));
  });

  it("hides and shows again with the same shell and screen, from the menu shortcut too", async () => {
    const { handlers, server, toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");
    const xterm = screens.at(-1);

    fireEvent.click(screen.getByRole("button", { name: "Hide the terminal" }));
    await waitFor(() => expect(screen.getByLabelText("Terminal", { selector: "section" }).hidden).toBe(true));
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    server.notify("app.menuCommand", { command: "toggleTerminal" });
    await waitFor(() => expect(terminalRegion()).toBeTruthy());

    expect(handlers["terminal.open"]).toHaveBeenCalledTimes(1);
    expect(handlers["terminal.kill"]).not.toHaveBeenCalled();
    expect(xterm?.disposed).toBe(false);
    expect(screens.at(-1)).toBe(xterm);
  });

  it("restarts and kills the shell from its toolbar", async () => {
    const { handlers, toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");

    fireEvent.click(screen.getByRole("button", { name: "Kill the terminal" }));
    await waitFor(() => expect(handlers["terminal.kill"]).toHaveBeenCalledWith({ terminalId: "terminal-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Restart the terminal" }));

    await waitFor(() => expect(handlers["terminal.kill"]).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(handlers["terminal.open"]).toHaveBeenCalledTimes(2));
  });

  it("shows why the shell couldn't start", async () => {
    const { handlers, toggle } = await openWorkspace();
    vi.mocked(handlers["terminal.open"]).mockImplementationOnce(async () => userError("node-pty didn't load."));
    fireEvent.click(toggle);

    expect(await screen.findByText("node-pty didn't load.", { selector: ".terminal-error" })).toBeTruthy();
    expect(screen.getByText("Not running")).toBeTruthy();
  });

  it("opens more terminals in tabs, each with its own shell, and switches between them", async () => {
    const { handlers, server, toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");
    const first = screens.at(-1);

    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    await waitFor(() => expect(terminalTabs()).toHaveLength(2));
    await waitFor(() => expect(screen.getAllByText("zsh")).toHaveLength(2));
    const second = screens.at(-1);
    const [tabOne, tabTwo] = terminalTabs();
    expect(tabTwo?.getAttribute("aria-selected")).toBe("true");
    second?.typed("ls\r");
    server.notify("terminal.output", { terminalId: "terminal-1", data: "one" });
    server.notify("terminal.output", { terminalId: "terminal-2", data: "two" });

    await waitFor(() =>
      expect(handlers["terminal.write"]).toHaveBeenCalledWith({ terminalId: "terminal-2", data: "ls\r" }),
    );
    await waitFor(() => expect(first?.text).toBe("one"));
    expect(second?.text).toBe("two");
    const panels = within(screen.getByLabelText("Terminal", { selector: "section" })).getAllByRole("tabpanel", {
      hidden: true,
    });
    expect(panels.map((panel) => panel.hidden)).toEqual([true, false]);

    if (tabOne) fireEvent.click(tabOne);
    expect(tabOne?.getAttribute("aria-selected")).toBe("true");
    expect(panels.map((panel) => panel.hidden)).toEqual([false, true]);
    if (tabOne) fireEvent.keyDown(tabOne, { key: "ArrowRight" });
    expect(tabTwo?.getAttribute("aria-selected")).toBe("true");
  });

  it("closes a tab and its shell, and hides the panel when the last one closes", async () => {
    const { handlers, toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    await waitFor(() => expect(screen.getAllByText("zsh")).toHaveLength(2));

    fireEvent.click(screen.getByRole("button", { name: "Close terminal 2" }));
    await waitFor(() => expect(handlers["terminal.kill"]).toHaveBeenCalledWith({ terminalId: "terminal-2" }));
    expect(terminalTabs()).toHaveLength(1);
    expect(terminalTabs()[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Close terminal 1" }));

    await waitFor(() => expect(handlers["terminal.kill"]).toHaveBeenCalledWith({ terminalId: "terminal-1" }));
    await waitFor(() => expect(screen.getByLabelText("Terminal", { selector: "section" }).hidden).toBe(true));
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(toggle);
    await waitFor(() => expect(handlers["terminal.open"]).toHaveBeenCalledTimes(3));
    expect(terminalTabs()).toHaveLength(1);
  });

  it("opens a new terminal tab from the menu, showing the panel if it is hidden", async () => {
    const { handlers, server } = await openWorkspace();

    server.notify("app.menuCommand", { command: "newTerminal" });
    await waitFor(() => expect(terminalRegion()).toBeTruthy());
    await waitFor(() => expect(handlers["terminal.open"]).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Hide the terminal" }));
    server.notify("app.menuCommand", { command: "newTerminal" });

    await waitFor(() => expect(terminalTabs()).toHaveLength(2));
    expect(terminalRegion()).toBeTruthy();
    await waitFor(() => expect(handlers["terminal.open"]).toHaveBeenCalledTimes(2));
  });

  it("reattaches to the shells still running after a reload", async () => {
    const { handlers, toggle } = await openWorkspace({
      "terminal.list": vi.fn(async () => [
        { terminalId: "terminal-4", shell: "/bin/zsh" },
        { terminalId: "terminal-6", shell: "/bin/bash" },
      ]),
    });
    fireEvent.click(toggle);

    await waitFor(() => expect(terminalTabs()).toHaveLength(2));
    await waitFor(() => expect(handlers["terminal.open"]).toHaveBeenCalledTimes(2));
    expect(handlers["terminal.open"]).toHaveBeenCalledWith({ cols: 80, rows: 24, terminalId: "terminal-4" });
    expect(handlers["terminal.open"]).toHaveBeenCalledWith({ cols: 80, rows: 24, terminalId: "terminal-6" });
    expect(terminalTabs()[0]?.getAttribute("aria-selected")).toBe("true");
  });

  it(`stops at ${TERMINAL_LIMIT} tabs`, async () => {
    const { toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");
    const add = screen.getByRole("button", { name: "New terminal" });

    for (let opened = 1; opened < TERMINAL_LIMIT; opened += 1) fireEvent.click(add);

    await waitFor(() => expect(terminalTabs()).toHaveLength(TERMINAL_LIMIT));
    expect(add.hasAttribute("disabled")).toBe(true);
    expect(within(screen.getByRole("tablist", { name: "Terminals" })).getByText(String(TERMINAL_LIMIT))).toBeTruthy();
  });

  it("remembers its height, within limits", async () => {
    localStorage.setItem(TERMINAL_HEIGHT_STORAGE_KEY, "5000");
    const { toggle } = await openWorkspace();
    fireEvent.click(toggle);
    const region = await screen.findByRole("region", { name: "Terminal" });
    expect(region.style.height).toBe("900px");

    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize the terminal" }), { key: "ArrowDown" });

    expect(region.style.height).toBe("876px");
    expect(localStorage.getItem(TERMINAL_HEIGHT_STORAGE_KEY)).toBe("876");
    expect(clampTerminalHeight(10)).toBe(120);
  });
});

describe("asking about terminal output", () => {
  const chatBox = () =>
    within(screen.getByRole("region", { name: "Chat" })).getByRole("textbox", { name: "Message LarkCode" });

  it("offers Ask LarkCode while output is selected and sends the output with the question", async () => {
    const { handlers, toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");
    const xterm = screens.at(-1);
    expect(screen.queryByRole("button", { name: "Ask LarkCode" })).toBeNull();

    act(() => xterm?.select("$ npm test   \r\nFAIL sum.test.js\n\n"));
    fireEvent.click(await screen.findByRole("button", { name: "Ask LarkCode" }));

    const chat = screen.getByRole("region", { name: "Chat" });
    expect(within(chat).getByText("Output from terminal 1")).toBeTruthy();
    const box = chatBox();
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "Why does this fail?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({
        message: "Why does this fail?",
        mode: "code",
        code: { view: "terminal", terminal: 1, shell: "zsh", text: "$ npm test\nFAIL sum.test.js" },
      }),
    );

    act(() => xterm?.select(""));
    expect(screen.queryByRole("button", { name: "Ask LarkCode" })).toBeNull();
  });

  it("asks from the right-click menu, and sends the output alone to be explained", async () => {
    const { handlers, toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");
    const before = screens.length;
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    await waitFor(() => expect(terminalTabs()).toHaveLength(2));
    await waitFor(() => expect(screens).toHaveLength(before + 1));
    const second = screens.at(-1);
    act(() => second?.select("Error: EADDRINUSE"));

    fireEvent.contextMenu(terminalScreens().at(-1) as HTMLElement, {
      clientX: 40,
      clientY: 50,
    });
    const menu = screen.getByRole("menu", { name: "Terminal" });
    const ask = within(menu).getByRole("menuitem", { name: "Ask LarkCode about this" });
    expect(document.activeElement).toBe(ask);
    fireEvent.click(ask);

    expect(screen.queryByRole("menu")).toBeNull();
    expect(chatBox().getAttribute("placeholder")).toMatch(/Ask about the selected output/);
    fireEvent.click(within(screen.getByRole("region", { name: "Chat" })).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({
        message: "Explain this output.",
        mode: "code",
        code: { view: "terminal", terminal: 2, shell: "zsh", text: "Error: EADDRINUSE" },
      }),
    );
  });

  it("says how to ask when nothing is selected, and closes on Escape", async () => {
    const { toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");

    fireEvent.contextMenu(terminalScreens()[0] as HTMLElement);
    const menu = screen.getByRole("menu", { name: "Terminal" });
    expect(within(menu).getByText(/Select some output first/)).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Ask LarkCode about this" }).hasAttribute("disabled")).toBe(true);
    expect(within(menu).getByRole("menuitem", { name: "Copy" }).hasAttribute("disabled")).toBe(true);

    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes the menu when the user clicks elsewhere", async () => {
    const { toggle } = await openWorkspace();
    fireEvent.click(toggle);
    await screen.findByText("zsh");
    act(() => screens.at(-1)?.select("ls"));

    fireEvent.contextMenu(terminalScreens()[0] as HTMLElement);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("terminal selections", () => {
  it("drop spaces at line ends and blank lines around the output", () => {
    expect(terminalSelection("  a  \r\n\r\nb\t\n\n", 3, "bash")).toEqual({
      view: "terminal",
      terminal: 3,
      shell: "bash",
      text: "  a\n\nb",
    });
    expect(terminalSelection(" \n \n", 1)).toBeUndefined();
    expect(terminalSelection("x", 1)).toEqual({ view: "terminal", terminal: 1, text: "x" });
  });

  it("keep the end of output too long to send, from the start of a line", () => {
    const line = "0123456789".repeat(9);
    const long = Array.from({ length: 400 }, (_, i) => `${i} ${line}`).join("\n");
    const text = terminalSelection(long, 1)?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(MAX_CODE_SELECTION_CHARS);
    expect(text.startsWith(`${EARLIER_OUTPUT_LEFT_OUT}\n`)).toBe(true);
    expect(text.split("\n")[1]).toMatch(new RegExp(`^\\d+ ${line}$`));
    expect(text.endsWith(`399 ${line}`)).toBe(true);

    const oneLine = terminalSelection("y".repeat(MAX_CODE_SELECTION_CHARS + 50), 1)?.text ?? "";
    expect(oneLine.length).toBeLessThanOrEqual(MAX_CODE_SELECTION_CHARS);
  });

  it("open their menu inside the window", () => {
    const size = { width: 200, height: 80 };
    const bounds = { width: 800, height: 600 };
    expect(placeMenu({ x: 100, y: 100 }, size, bounds)).toEqual({ x: 100, y: 100 });
    expect(placeMenu({ x: 790, y: 590 }, size, bounds)).toEqual({ x: 592, y: 510 });
    expect(placeMenu({ x: 0, y: 0 }, size, bounds)).toEqual({ x: 8, y: 8 });
  });
});

describe("terminal helpers", () => {
  it("select the next tab when one closes, or the one before when it was last", () => {
    expect(neighbourAfterClose(["a", "b", "c"], 1)).toBe("c");
    expect(neighbourAfterClose(["a", "b", "c"], 2)).toBe("b");
    expect(neighbourAfterClose(["a"], 0)).toBeUndefined();
  });

  it("name the shell without its folder", () => {
    expect(shellName("/bin/zsh")).toBe("zsh");
    expect(shellName("C:\\Windows\\System32\\powershell.exe")).toBe("powershell.exe");
    expect(shellName("powershell.exe")).toBe("powershell.exe");
  });

  it("keep Ctrl+` for the menu instead of typing it into the shell", () => {
    expect(isToggleShortcut({ ctrlKey: true, key: "`", code: "Backquote" })).toBe(true);
    expect(isToggleShortcut({ ctrlKey: true, key: "Dead", code: "Backquote" })).toBe(true);
    expect(isToggleShortcut({ ctrlKey: true, key: "~", code: "Backquote" })).toBe(true);
    expect(isToggleShortcut({ ctrlKey: false, key: "`", code: "Backquote" })).toBe(false);
    expect(isToggleShortcut({ ctrlKey: true, key: "c", code: "KeyC" })).toBe(false);
  });

  it("leave copy and paste to the app on Windows and Linux, but interrupt when nothing is selected", () => {
    const key = (key: string, mods: { ctrl?: boolean; shift?: boolean } = {}) => ({
      key,
      code: `Key${key.toUpperCase()}`,
      ctrlKey: mods.ctrl ?? false,
      shiftKey: mods.shift ?? false,
      altKey: false,
      metaKey: false,
    });
    const pc = { isMac: false, hasSelection: false };
    const mac = { isMac: true, hasSelection: true };

    expect(shouldTypeKey(key("c", { ctrl: true }), pc)).toBe(true);
    expect(shouldTypeKey(key("c", { ctrl: true }), { ...pc, hasSelection: true })).toBe(false);
    expect(shouldTypeKey(key("C", { ctrl: true, shift: true }), pc)).toBe(false);
    expect(shouldTypeKey(key("v", { ctrl: true }), pc)).toBe(false);
    expect(shouldTypeKey(key("d", { ctrl: true }), pc)).toBe(true);
    expect(shouldTypeKey(key("a"), pc)).toBe(true);
    expect(shouldTypeKey(key("c", { ctrl: true }), mac)).toBe(true);
    expect(shouldTypeKey(key("v", { ctrl: true }), mac)).toBe(true);
    expect(shouldTypeKey({ ...key("`", { ctrl: true }), code: "Backquote" }, mac)).toBe(false);
  });
});
