import { TERMINAL_LIMIT } from "@larkcode/rpc";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_PID, fakeSpawn } from "./fake-pty.js";
import {
  createTerminalHost,
  defaultShell,
  KILLED_EXIT_CODE,
  keepEnd,
  TERMINAL_BACKLOG_LIMIT,
  terminalEnv,
} from "./terminal-host.js";

afterEach(() => {
  vi.useRealTimers();
});

function host(options: { env?: Record<string, string>; platform?: NodeJS.Platform } = {}) {
  const pty = fakeSpawn();
  const notify = vi.fn();
  const terminals = createTerminalHost({
    spawn: pty.spawn,
    notify,
    env: options.env ?? { SHELL: "/bin/zsh", PATH: "/usr/bin" },
    platform: options.platform ?? "linux",
    flushDelayMs: 5,
  });
  return { terminals, notify, started: pty.started };
}

describe("the terminal's shell", () => {
  it("is PowerShell on Windows and the user's $SHELL elsewhere, a login shell on macOS", () => {
    expect(defaultShell("win32", { SHELL: "/bin/zsh" })).toEqual({ file: "powershell.exe", args: ["-NoLogo"] });
    expect(defaultShell("darwin", { SHELL: "/opt/homebrew/bin/fish" })).toEqual({
      file: "/opt/homebrew/bin/fish",
      args: ["-l"],
    });
    expect(defaultShell("linux", { SHELL: "/usr/bin/zsh" })).toEqual({ file: "/usr/bin/zsh", args: [] });
  });

  it("falls back to the OS's usual shell when $SHELL isn't set", () => {
    expect(defaultShell("darwin", {}).file).toBe("/bin/zsh");
    expect(defaultShell("linux", { SHELL: " " }).file).toBe("/bin/bash");
  });

  it("gets the app's environment without Electron's variables, and says it is a colour terminal", () => {
    const env = terminalEnv(
      { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1", ELECTRON_RENDERER_URL: "http://localhost", UNSET: undefined },
      "linux",
    );

    expect(env).toEqual({ PATH: "/usr/bin", TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "LarkCode" });
  });

  it("gets a UTF-8 locale on macOS only when it has none", () => {
    expect(terminalEnv({}, "darwin").LANG).toBe("en_US.UTF-8");
    expect(terminalEnv({ LANG: "fr_FR.UTF-8" }, "darwin").LANG).toBe("fr_FR.UTF-8");
    expect(terminalEnv({ LC_ALL: "C" }, "darwin").LANG).toBeUndefined();
    expect(terminalEnv({}, "linux").LANG).toBeUndefined();
  });
});

describe("a window's terminal", () => {
  it("starts the shell in the project folder at the screen's size", () => {
    const { terminals, started } = host();

    const view = terminals.open({ cwd: "/work/demo", cols: 100, rows: 30 });

    expect(view).toEqual({ terminalId: "terminal-1", shell: "/bin/zsh", cwd: "/work/demo", backlog: "" });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ file: "/bin/zsh", args: [] });
    expect(started[0]?.options).toMatchObject({ cwd: "/work/demo", cols: 100, rows: 30, name: "xterm-256color" });
    expect(started[0]?.options.env.TERM_PROGRAM).toBe("LarkCode");
  });

  it("types into the shell and resizes it", () => {
    const { terminals, started } = host();
    const { terminalId } = terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 });

    terminals.write(terminalId, "ls\r");
    terminals.resize(terminalId, { cols: 120, rows: 40 });

    expect(started[0]?.written).toEqual(["ls\r"]);
    expect(started[0]?.sizes).toEqual([{ cols: 120, rows: 40 }]);
  });

  it("gathers output for a moment and sends it to the page in order", () => {
    vi.useFakeTimers();
    const { terminals, notify, started } = host();
    const { terminalId } = terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 });

    started[0]?.print("a.ts\r\n");
    started[0]?.print("b.ts\r\n");
    expect(notify).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5);
    started[0]?.print("$ ");
    vi.advanceTimersByTime(5);

    expect(notify.mock.calls).toEqual([
      ["terminal.output", { terminalId, data: "a.ts\r\nb.ts\r\n" }],
      ["terminal.output", { terminalId, data: "$ " }],
    ]);
  });

  it("reattaches to a shell by id with what it printed and the new size", () => {
    vi.useFakeTimers();
    const { terminals, notify, started } = host();
    const first = terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 });
    started[0]?.print("hello\r\n");

    const again = terminals.open({ cwd: "/work/demo", cols: 90, rows: 20, terminalId: first.terminalId });

    expect(started).toHaveLength(1);
    expect(again).toEqual({ ...first, backlog: "hello\r\n" });
    expect(started[0]?.sizes).toEqual([{ cols: 90, rows: 20 }]);
    // The gathered output went out before the answer, so the page finds it in the backlog.
    expect(notify).toHaveBeenCalledWith("terminal.output", { terminalId: first.terminalId, data: "hello\r\n" });
    expect(() => terminals.open({ cwd: "/work/demo", cols: 80, rows: 24, terminalId: "terminal-9" })).toThrow(
      "That terminal has ended.",
    );
  });

  it("runs several shells side by side, each with its own input and output", () => {
    vi.useFakeTimers();
    const { terminals, notify, started } = host();
    const one = terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 });
    const two = terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 });

    terminals.write(two.terminalId, "npm test\r");
    started[0]?.print("one\r\n");
    started[1]?.print("two\r\n");
    vi.advanceTimersByTime(5);
    terminals.kill(one.terminalId);

    expect([one.terminalId, two.terminalId]).toEqual(["terminal-1", "terminal-2"]);
    expect(started[0]?.written).toEqual([]);
    expect(started[1]?.written).toEqual(["npm test\r"]);
    expect(notify.mock.calls).toEqual([
      ["terminal.output", { terminalId: "terminal-1", data: "one\r\n" }],
      ["terminal.output", { terminalId: "terminal-2", data: "two\r\n" }],
      ["terminal.exit", { terminalId: "terminal-1", exitCode: KILLED_EXIT_CODE }],
    ]);
    expect(started[1]?.isKilled).toBe(false);
    expect(terminals.list("/work/demo")).toEqual([{ terminalId: "terminal-2", shell: "/bin/zsh" }]);
    expect(terminals.list("/work/other")).toEqual([]);
    terminals.dispose();
    expect(started[1]?.isKilled).toBe(true);
    expect(terminals.list("/work/demo")).toEqual([]);
  });

  it(`runs at most ${TERMINAL_LIMIT} shells in a window`, () => {
    const { terminals } = host();
    const opened = Array.from({ length: TERMINAL_LIMIT }, () =>
      terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 }),
    );

    expect(() => terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 })).toThrow(
      `${TERMINAL_LIMIT} terminals are open, the most a window runs. Close one first.`,
    );
    terminals.kill(opened[0]?.terminalId ?? "");
    expect(terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 }).terminalId).toBe(`terminal-${TERMINAL_LIMIT + 1}`);
    terminals.dispose();
  });

  it("gives the chat each shell's output and process, named as the tabs are", () => {
    const { spawn, started } = fakeSpawn();
    const host = createTerminalHost({ spawn, notify: vi.fn(), env: {}, platform: "linux" });
    host.open({ cwd: "/project", cols: 80, rows: 24 });
    host.open({ cwd: "/project", cols: 80, rows: 24 });
    started[1]?.print("listening on 3000\r\n");

    expect(host.outputs("/project")).toEqual([
      { name: "Terminal 1", pid: FIRST_PID, output: "" },
      { name: "Terminal 2", pid: FIRST_PID + 1, output: "listening on 3000\r\n" },
    ]);
    expect(host.outputs("/other")).toEqual([]);
  });

  it("keeps only the end of a long backlog", () => {
    expect(keepEnd("abcdef", 4)).toBe("cdef");
    expect(keepEnd("ab", 4)).toBe("ab");
    const { terminals, started } = host();
    terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 });
    started[0]?.print("x".repeat(TERMINAL_BACKLOG_LIMIT));
    started[0]?.print("end");

    const { backlog } = terminals.open({ cwd: "/work/demo", cols: 80, rows: 24, terminalId: "terminal-1" });

    expect(backlog).toHaveLength(TERMINAL_BACKLOG_LIMIT);
    expect(backlog.endsWith("xend")).toBe(true);
    terminals.dispose();
  });

  it("reports a shell that exits, after its last output, and starts a new one next time", () => {
    vi.useFakeTimers();
    const { terminals, notify, started } = host();
    const { terminalId } = terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 });

    started[0]?.print("logout\r\n");
    started[0]?.exit(0);

    expect(notify.mock.calls).toEqual([
      ["terminal.output", { terminalId, data: "logout\r\n" }],
      ["terminal.exit", { terminalId, exitCode: 0 }],
    ]);
    expect(() => terminals.write(terminalId, "ls\r")).toThrow("That terminal has ended. Open a new one.");
    expect(terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 }).terminalId).toBe("terminal-2");
    expect(started).toHaveLength(2);
    terminals.dispose();
  });

  it("kills the shell, reports it once and ignores a stale id", () => {
    const { terminals, notify, started } = host();
    const { terminalId } = terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 });

    terminals.kill(terminalId);
    started[0]?.exit(1);
    terminals.kill(terminalId);

    expect(started[0]?.isKilled).toBe(true);
    expect(notify.mock.calls).toEqual([["terminal.exit", { terminalId, exitCode: KILLED_EXIT_CODE }]]);
  });

  it("ends the old project's shells when opened for another project", () => {
    const { terminals, started } = host();
    terminals.open({ cwd: "/work/one", cols: 80, rows: 24 });
    terminals.open({ cwd: "/work/one", cols: 80, rows: 24 });

    const view = terminals.open({ cwd: "/work/two", cols: 80, rows: 24 });

    expect(started.map((pty) => pty.isKilled)).toEqual([true, true, false]);
    expect(view).toMatchObject({ terminalId: "terminal-3", cwd: "/work/two", backlog: "" });
    terminals.dispose();
    expect(started[2]?.isKilled).toBe(true);
  });

  it("says which shell couldn't start", () => {
    const terminals = createTerminalHost({
      spawn: () => {
        throw new Error("posix_spawnp failed.");
      },
      notify: vi.fn(),
      env: { SHELL: "/bin/nosuch" },
      platform: "linux",
    });

    expect(() => terminals.open({ cwd: "/work/demo", cols: 80, rows: 24 })).toThrow(
      "The terminal couldn't start /bin/nosuch: posix_spawnp failed.",
    );
  });
});
