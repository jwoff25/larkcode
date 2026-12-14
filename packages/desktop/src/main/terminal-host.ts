import { LarkCodeError } from "@larkcode/core";
import type { RpcServer, TerminalView } from "@larkcode/rpc";

/** The part of a pseudo-terminal process (node-pty's `IPty`) the host uses; faked in tests. */
export interface PtyProcess {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/** Starts `file` with `args` in a pseudo-terminal (node-pty's `spawn`). */
export type SpawnPty = (
  file: string,
  args: readonly string[],
  options: { name: string; cwd: string; cols: number; rows: number; env: Record<string, string> },
) => PtyProcess;

/** The shell a terminal runs, and its arguments. */
export interface ShellCommand {
  file: string;
  args: string[];
}

/** Options for `createTerminalHost`. */
export interface TerminalHostOptions {
  spawn: SpawnPty;
  notify: RpcServer["notify"];
  /** The environment the app was started from; the shell gets a cleaned copy (see `terminalEnv`). */
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  /** How long output is gathered before it is sent to the page, so a busy command sends a few large messages. */
  flushDelayMs?: number;
}

/** The terminal behind one window: at most one shell, in the open project's folder. */
export interface TerminalHost {
  /** Starts the shell in `cwd`, or returns the running one with its backlog. */
  open(options: { cwd: string; cols: number; rows: number }): TerminalView;
  /** @throws LarkCodeError when `terminalId` isn't the running shell (it ended, or the project changed). */
  write(terminalId: string, data: string): void;
  /** @throws LarkCodeError when `terminalId` isn't the running shell. */
  resize(terminalId: string, size: { cols: number; rows: number }): void;
  /** Ends the shell if `terminalId` is still running; does nothing otherwise. */
  kill(terminalId: string): void;
  /** Ends the shell, if any; for closing the window or opening another project. */
  dispose(): void;
}

/** How much of a terminal's output is kept for a page that reattaches, in characters (the end of it). */
export const TERMINAL_BACKLOG_LIMIT = 200_000;
const DEFAULT_FLUSH_DELAY_MS = 8;
/** The exit code `terminal.exit` reports for a shell that was killed rather than exiting. */
export const KILLED_EXIT_CODE = -1;

/** The user's shell: PowerShell on Windows, otherwise `$SHELL` (a login shell on macOS, so it reads the profile). */
export function defaultShell(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): ShellCommand {
  if (platform === "win32") return { file: "powershell.exe", args: ["-NoLogo"] };
  const file = env.SHELL?.trim() || (platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  // An app opened from the Finder doesn't inherit the PATH a terminal has; a login shell reads the profile that sets
  // it, as Terminal.app does.
  return { file, args: platform === "darwin" ? ["-l"] : [] };
}

/**
 * The shell's environment: the app's own, without Electron's variables (which would make a `node` started from it act
 * as Electron) and with what terminal programs look for. API keys saved in the app are never added.
 */
export function terminalEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || name.startsWith("ELECTRON_")) continue;
    result[name] = value;
  }
  result.TERM = "xterm-256color";
  result.COLORTERM = "truecolor";
  result.TERM_PROGRAM = "LarkCode";
  // Without a locale, macOS shells print accented and other non-ASCII characters as escapes.
  if (platform === "darwin" && !result.LANG && !result.LC_ALL) result.LANG = "en_US.UTF-8";
  return result;
}

/** `text` without its start when longer than `limit` characters. */
export function keepEnd(text: string, limit: number): string {
  return text.length > limit ? text.slice(text.length - limit) : text;
}

interface RunningTerminal {
  terminalId: string;
  shell: string;
  cwd: string;
  pty: PtyProcess;
  backlog: string;
  pending: string;
  flushTimer: ReturnType<typeof setTimeout> | undefined;
  stopListening(): void;
}

/**
 * One window's terminal. The shell keeps running while the panel is hidden, and only ends when the user kills it,
 * it exits, another project is opened in the window or the window closes. Its output goes to the page as
 * `terminal.output` notifications, gathered for a few milliseconds at a time.
 */
export function createTerminalHost(options: TerminalHostOptions): TerminalHost {
  const flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
  let running: RunningTerminal | undefined;
  let started = 0;

  const flush = (terminal: RunningTerminal): void => {
    if (terminal.flushTimer !== undefined) clearTimeout(terminal.flushTimer);
    terminal.flushTimer = undefined;
    if (terminal.pending === "") return;
    const data = terminal.pending;
    terminal.pending = "";
    options.notify("terminal.output", { terminalId: terminal.terminalId, data });
  };

  const end = (terminal: RunningTerminal, exitCode: number): void => {
    if (running !== terminal) return;
    flush(terminal);
    terminal.stopListening();
    running = undefined;
    options.notify("terminal.exit", { terminalId: terminal.terminalId, exitCode });
  };

  const current = (terminalId: string): RunningTerminal => {
    if (running?.terminalId !== terminalId) throw new LarkCodeError("That terminal has ended. Open a new one.");
    return running;
  };

  const kill = (terminalId: string): void => {
    if (running?.terminalId !== terminalId) return;
    const terminal = running;
    end(terminal, KILLED_EXIT_CODE);
    terminal.pty.kill();
  };
  const dispose = (): void => {
    if (running) kill(running.terminalId);
  };

  return {
    open({ cwd, cols, rows }) {
      if (running && running.cwd !== cwd) dispose();
      if (running) {
        flush(running);
        running.pty.resize(cols, rows);
        return { terminalId: running.terminalId, shell: running.shell, cwd, backlog: running.backlog };
      }
      const shell = defaultShell(options.platform, options.env);
      let pty: PtyProcess;
      try {
        pty = options.spawn(shell.file, shell.args, {
          name: "xterm-256color",
          cwd,
          cols,
          rows,
          env: terminalEnv(options.env, options.platform),
        });
      } catch (err) {
        if (err instanceof LarkCodeError) throw err;
        throw new LarkCodeError(
          `The terminal couldn't start ${shell.file}: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      started += 1;
      const terminal: RunningTerminal = {
        terminalId: `terminal-${started}`,
        shell: shell.file,
        cwd,
        pty,
        backlog: "",
        pending: "",
        flushTimer: undefined,
        stopListening: () => {},
      };
      const dataListener = pty.onData((data) => {
        if (running !== terminal) return;
        terminal.backlog = keepEnd(terminal.backlog + data, TERMINAL_BACKLOG_LIMIT);
        terminal.pending += data;
        terminal.flushTimer ??= setTimeout(() => flush(terminal), flushDelayMs);
      });
      const exitListener = pty.onExit(({ exitCode }) => end(terminal, exitCode));
      terminal.stopListening = () => {
        dataListener.dispose();
        exitListener.dispose();
      };
      running = terminal;
      return { terminalId: terminal.terminalId, shell: terminal.shell, cwd, backlog: "" };
    },
    write(terminalId, data) {
      current(terminalId).pty.write(data);
    },
    resize(terminalId, { cols, rows }) {
      current(terminalId).pty.resize(cols, rows);
    },
    kill,
    dispose,
  };
}
