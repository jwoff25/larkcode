import type { MethodHandlers } from "@larkcode/rpc";
import { describe, expect, it, vi } from "vitest";
import {
  connectTerminal,
  endedMessage,
  type TerminalScreen,
  type TerminalStatus,
} from "./terminal/terminal-connection.js";
import { fakeSession } from "./test-fixtures.js";

/** A screen that records what it shows. */
function fakeScreen(): TerminalScreen & { text: string; resets: number } {
  return {
    cols: 80,
    rows: 24,
    text: "",
    resets: 0,
    write(data) {
      this.text += data;
    },
    reset() {
      this.text = "";
      this.resets += 1;
    },
  };
}

function connect(overrides: Partial<MethodHandlers> = {}) {
  const session = fakeSession(overrides);
  const screen = fakeScreen();
  const statuses: TerminalStatus[] = [];
  const connection = connectTerminal({ client: session.client, screen, onStatus: (status) => statuses.push(status) });
  const latest = () => statuses.at(-1);
  return { ...session, screen, connection, statuses, latest };
}

describe("the terminal connection", () => {
  it("opens a shell at the screen's size, shows its output and sends keystrokes", async () => {
    const { connection, handlers, server, screen, latest } = connect();
    await vi.waitFor(() => expect(latest()).toEqual({ kind: "running", shell: "/bin/zsh" }));

    server.notify("terminal.output", { terminalId: "terminal-1", data: "$ " });
    connection.input("ls\r");

    await vi.waitFor(() => expect(screen.text).toBe("$ "));
    await vi.waitFor(() =>
      expect(handlers["terminal.write"]).toHaveBeenCalledWith({ terminalId: "terminal-1", data: "ls\r" }),
    );
    expect(handlers["terminal.open"]).toHaveBeenCalledWith({ cols: 80, rows: 24 });
  });

  it("replays what a running shell printed before, then output that came while it answered, once each", async () => {
    let answer: (view: { terminalId: string; shell: string; cwd: string; backlog: string }) => void = () => {};
    const { server, screen, latest } = connect({
      "terminal.open": () => new Promise((resolve) => (answer = resolve)),
    });
    await vi.waitFor(() => expect(latest()).toEqual({ kind: "starting" }));

    server.notify("terminal.output", { terminalId: "terminal-7", data: "new " });
    server.notify("terminal.output", { terminalId: "terminal-3", data: "someone else's " });
    await new Promise((resolve) => setTimeout(resolve, 0));
    answer({ terminalId: "terminal-7", shell: "/bin/bash", cwd: "/work/demo", backlog: "old " });

    await vi.waitFor(() => expect(latest()).toEqual({ kind: "running", shell: "/bin/bash" }));
    expect(screen.text).toBe("old new ");
  });

  it("sends what was typed while the shell started once it runs", async () => {
    const { connection, handlers, latest } = connect();
    connection.input("e");
    connection.input("cho\r");

    await vi.waitFor(() => expect(latest()?.kind).toBe("running"));
    await vi.waitFor(() =>
      expect(handlers["terminal.write"]).toHaveBeenCalledWith({ terminalId: "terminal-1", data: "echo\r" }),
    );
  });

  it("says when the shell ends, and starts a new one on Enter", async () => {
    let opened = 0;
    const { connection, handlers, server, screen, latest } = connect({
      "terminal.open": vi.fn(async () => {
        opened += 1;
        return { terminalId: `terminal-${opened}`, shell: "/bin/zsh", cwd: "/work/demo", backlog: "" };
      }),
    });
    await vi.waitFor(() => expect(latest()?.kind).toBe("running"));

    server.notify("terminal.exit", { terminalId: "terminal-1", exitCode: 0 });
    await vi.waitFor(() => expect(latest()).toEqual({ kind: "ended", exitCode: 0 }));
    expect(screen.text).toBe(endedMessage(0));
    connection.input("x");
    expect(handlers["terminal.open"]).toHaveBeenCalledTimes(1);
    connection.input("\r");

    await vi.waitFor(() => expect(latest()).toEqual({ kind: "running", shell: "/bin/zsh" }));
    expect(screen.text).toBe("");
    expect(handlers["terminal.write"]).not.toHaveBeenCalled();
  });

  it("restarts on a clean screen without an 'ended' line, and kills on request", async () => {
    let opened = 0;
    const kill = vi.fn(async () => {
      session.server.notify("terminal.exit", { terminalId: `terminal-${opened}`, exitCode: -1 });
      return null;
    });
    const session = connect({
      "terminal.open": vi.fn(async () => {
        opened += 1;
        return { terminalId: `terminal-${opened}`, shell: "/bin/zsh", cwd: "/work/demo", backlog: "" };
      }),
      "terminal.kill": kill,
    });
    await vi.waitFor(() => expect(session.latest()?.kind).toBe("running"));

    session.connection.restart();
    await vi.waitFor(() => expect(opened).toBe(2));
    await vi.waitFor(() => expect(session.latest()?.kind).toBe("running"));
    expect(kill).toHaveBeenCalledWith({ terminalId: "terminal-1" });
    expect(session.screen.text).toBe("");
    expect(session.screen.resets).toBe(1);

    session.connection.kill();
    await vi.waitFor(() => expect(session.latest()).toEqual({ kind: "ended", exitCode: -1 }));
    expect(session.screen.text).toContain("Shell ended.");
  });

  it("tells the shell the new size, and shows why it couldn't start", async () => {
    const ok = connect();
    await vi.waitFor(() => expect(ok.latest()?.kind).toBe("running"));
    ok.connection.resize();
    await vi.waitFor(() =>
      expect(ok.handlers["terminal.resize"]).toHaveBeenCalledWith({ terminalId: "terminal-1", cols: 80, rows: 24 }),
    );

    const { userError } = await import("./test-fixtures.js");
    const failing = connect({ "terminal.open": vi.fn(async () => userError("The terminal isn't available.")) });
    await vi.waitFor(() =>
      expect(failing.latest()).toEqual({ kind: "failed", message: "The terminal isn't available." }),
    );
  });

  it("stops showing output once disposed, leaving the shell running", async () => {
    const { connection, server, screen, handlers, latest } = connect();
    await vi.waitFor(() => expect(latest()?.kind).toBe("running"));

    connection.dispose();
    server.notify("terminal.output", { terminalId: "terminal-1", data: "late" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.text).toBe("");
    expect(handlers["terminal.kill"]).not.toHaveBeenCalled();
  });
});
