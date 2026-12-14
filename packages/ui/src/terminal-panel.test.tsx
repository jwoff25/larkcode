import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { clampTerminalHeight, shellName, TERMINAL_HEIGHT_STORAGE_KEY } from "./terminal/terminal-panel.js";
import { isToggleShortcut, shouldTypeKey, type XtermScreen } from "./terminal/xterm-screen.js";
import { fakeSession, sessionView, userError } from "./test-fixtures.js";

/** The fake xterm.js screens the panel created, newest last. */
const screens: (XtermScreen & { typed: (data: string) => void; text: string; disposed: boolean })[] = [];

// xterm.js needs a real browser (canvas, font measuring); the panel's logic is tested against a fake screen.
vi.mock("./terminal/xterm-screen.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./terminal/xterm-screen.js")>();
  return {
    ...actual,
    createXtermScreen: vi.fn(async () => {
      const listeners = new Set<(data: string) => void>();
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
      };
      screens.push(fake);
      return fake;
    }),
  };
});

async function openWorkspace() {
  const view = sessionView();
  const session = fakeSession({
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

describe("terminal helpers", () => {
  it("name the shell without its folder", () => {
    expect(shellName("/bin/zsh")).toBe("zsh");
    expect(shellName("C:\\Windows\\System32\\powershell.exe")).toBe("powershell.exe");
    expect(shellName("powershell.exe")).toBe("powershell.exe");
  });

  it("keep Ctrl+` for the menu instead of typing it into the shell", () => {
    expect(isToggleShortcut({ ctrlKey: true, key: "`", code: "Backquote" })).toBe(true);
    expect(isToggleShortcut({ ctrlKey: true, key: "Dead", code: "Backquote" })).toBe(true);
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
