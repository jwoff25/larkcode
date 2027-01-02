import { t } from "@larkcode/i18n";
import type { RpcClient } from "@larkcode/rpc";

/** The calls the terminal makes to the host. */
export type TerminalClient = Pick<RpcClient, "call" | "on">;

/** Where the terminal's text goes: the xterm.js terminal in the app, a fake in tests. */
export interface TerminalScreen {
  readonly cols: number;
  readonly rows: number;
  write(data: string): void;
  /** Clears the screen and scrollback, for a fresh shell. */
  reset(): void;
}

/** What the terminal panel shows about its shell. */
export type TerminalStatus =
  | { kind: "starting" }
  | { kind: "running"; shell: string }
  | { kind: "ended"; exitCode: number }
  | { kind: "failed"; message: string };

/** What the panel can do with its shell. */
export interface TerminalConnection {
  /** Sends keystrokes or pasted text. Once the shell has ended, Enter starts a new one. */
  input(data: string): void;
  /** Tells the shell the screen's new size. */
  resize(): void;
  /** Ends the shell and starts a new one on a clean screen (not while one is starting). */
  restart(): void;
  /** Ends the shell. */
  kill(): void;
  /** Ends the shell, or the one still starting once it starts, and stops listening: for closing its tab. */
  close(): void;
  /** Stops listening; the shell keeps running in the host, for the next connection to reattach to. */
  dispose(): void;
}

/** Printed when the shell ends: `exitCode` is the shell's, or -1 when it was killed. */
export function endedMessage(exitCode: number): string {
  const what = exitCode === -1 ? t`Shell ended.` : t`Shell exited with code ${exitCode}.`;
  return t`\r\n\x1b[2m[${what} Press Enter to start a new one.]\x1b[0m\r\n`;
}

/**
 * Connects `screen` to a new shell in the open project, or, given `attachTo`, to that running shell (whose earlier
 * output is replayed). Output that arrives before the host answers is held until it does, so nothing is lost or
 * shown twice: a new shell's is shown after the answer, and a running shell's is already in its backlog.
 */
export function connectTerminal(options: {
  client: TerminalClient;
  screen: TerminalScreen;
  onStatus: (status: TerminalStatus) => void;
  /** A running shell's id, from `terminal.list`; a new shell starts when it is left out. */
  attachTo?: string;
}): TerminalConnection {
  const { client, screen, onStatus } = options;
  let terminalId: string | undefined;
  let status: TerminalStatus = { kind: "starting" };
  let isDisposed = false;
  /** Set when the tab closed: a shell still starting then is ended as soon as it has an id. */
  let isClosing = false;
  /** Output for terminals this connection doesn't know yet, while `terminal.open` is answering. */
  let early: { terminalId: string; data: string }[] = [];
  /** Typed while the shell is starting; sent once it runs. */
  let queued = "";

  const setStatus = (next: TerminalStatus): void => {
    status = next;
    if (!isDisposed) onStatus(next);
  };

  const fail = (err: unknown): void => {
    setStatus({ kind: "failed", message: err instanceof Error ? err.message : String(err) });
  };

  const send = (data: string): void => {
    if (terminalId === undefined) return;
    client.call("terminal.write", { terminalId, data }).catch(fail);
  };

  const start = (attachTo?: string): void => {
    // A restart that finishes after the tab closed starts nothing.
    if (isDisposed) return;
    setStatus({ kind: "starting" });
    terminalId = undefined;
    early = [];
    const size = { cols: screen.cols, rows: screen.rows };
    client.call("terminal.open", attachTo === undefined ? size : { ...size, terminalId: attachTo }).then(
      (opened) => {
        if (isClosing) {
          client.call("terminal.kill", { terminalId: opened.terminalId }).catch(() => {});
          return;
        }
        if (isDisposed) return;
        terminalId = opened.terminalId;
        if (opened.backlog !== "") screen.write(opened.backlog);
        // The host sends a running shell's gathered output before it answers, so that output is in the backlog.
        if (attachTo === undefined)
          for (const output of early) if (output.terminalId === opened.terminalId) screen.write(output.data);
        early = [];
        setStatus({ kind: "running", shell: opened.shell });
        if (queued !== "") send(queued);
        queued = "";
      },
      (err: unknown) => {
        if (!isDisposed) fail(err);
      },
    );
  };

  const stops = [
    client.on("terminal.output", (output) => {
      if (output.terminalId === terminalId) screen.write(output.data);
      else if (terminalId === undefined) early.push(output);
    }),
    client.on("terminal.exit", (exit) => {
      if (exit.terminalId !== terminalId) return;
      terminalId = undefined;
      screen.write(endedMessage(exit.exitCode));
      setStatus({ kind: "ended", exitCode: exit.exitCode });
    }),
  ];

  const kill = (): void => {
    if (terminalId === undefined) return;
    client.call("terminal.kill", { terminalId }).catch(fail);
  };

  const dispose = (): void => {
    isDisposed = true;
    for (const stop of stops) stop();
  };

  start(options.attachTo);

  return {
    input(data) {
      if (status.kind === "running") send(data);
      else if (status.kind === "starting") queued += data;
      else if (data.includes("\r")) {
        screen.reset();
        start();
      }
    },
    resize() {
      if (terminalId === undefined) return;
      client.call("terminal.resize", { terminalId, cols: screen.cols, rows: screen.rows }).catch(fail);
    },
    restart() {
      if (status.kind === "starting") return;
      const running = terminalId;
      terminalId = undefined;
      screen.reset();
      if (running === undefined) {
        start();
        return;
      }
      // Its `terminal.exit` is ignored (the id is cleared above), so no "ended" line lands on the new screen.
      client.call("terminal.kill", { terminalId: running }).then(() => start(), fail);
    },
    kill,
    close() {
      isClosing = true;
      kill();
      dispose();
    },
    dispose,
  };
}
