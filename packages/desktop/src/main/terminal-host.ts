import { LarkCodeError, type TerminalOutput } from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { type RpcServer, TERMINAL_LIMIT, type TerminalSummary, type TerminalView } from "@larkcode/rpc";

/** The part of a pseudo-terminal process (node-pty's `IPty`) the host uses; faked in tests. */
export interface PtyProcess {
  /** The shell's process id, by which the programs started in it are found. */
  readonly pid: number;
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

/** The terminals behind one window: up to `TERMINAL_LIMIT` shells, all in the open project's folder. */
export interface TerminalHost {
  /**
   * Starts a new shell in `cwd`, or, given `terminalId`, returns that running shell with its backlog. Shells running
   * in another folder (the previous project's) are ended first.
   * @throws LarkCodeError when `terminalId` isn't running, `TERMINAL_LIMIT` shells already run, or the shell can't start.
   */
  open(options: { cwd: string; cols: number; rows: number; terminalId?: string }): TerminalView;
  /** The shells running in `cwd`, oldest first. */
  list(cwd: string): TerminalSummary[];
  /** What the shells running in `cwd` have printed, for the chat to look at, named in the order of their tabs. */
  outputs(cwd: string): TerminalOutput[];
  /** @throws LarkCodeError when `terminalId` isn't a running shell (it ended, or the project changed). */
  write(terminalId: string, data: string): void;
  /** @throws LarkCodeError when `terminalId` isn't a running shell. */
  resize(terminalId: string, size: { cols: number; rows: number }): void;
  /** Ends the shell if `terminalId` is still running; does nothing otherwise. */
  kill(terminalId: string): void;
  /** Ends every shell; for closing the window or opening another project. */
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
 * One window's terminals. Each shell keeps running while the panel is hidden, and only ends when the user kills it
 * (or closes its tab), it exits, another project is opened in the window or the window closes. Output goes to the
 * page as `terminal.output` notifications, gathered for a few milliseconds at a time.
 */
export function createTerminalHost(options: TerminalHostOptions): TerminalHost {
  const flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
  /** The running shells by id, oldest first (a Map keeps insertion order). */
  const running = new Map<string, RunningTerminal>();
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
    if (running.get(terminal.terminalId) !== terminal) return;
    flush(terminal);
    terminal.stopListening();
    running.delete(terminal.terminalId);
    options.notify("terminal.exit", { terminalId: terminal.terminalId, exitCode });
  };

  const current = (terminalId: string): RunningTerminal => {
    const terminal = running.get(terminalId);
    if (!terminal) throw new LarkCodeError(t`That terminal has ended. Open a new one.`);
    return terminal;
  };

  const kill = (terminalId: string): void => {
    const terminal = running.get(terminalId);
    if (!terminal) return;
    end(terminal, KILLED_EXIT_CODE);
    terminal.pty.kill();
  };
  const dispose = (): void => {
    for (const terminalId of [...running.keys()]) kill(terminalId);
  };

  const reattach = (terminalId: string, size: { cols: number; rows: number }): TerminalView => {
    const terminal = current(terminalId);
    // What was gathered goes out now, before the answer, so the backlog holds everything sent so far and the page
    // can drop output that reached it before the answer.
    flush(terminal);
    terminal.pty.resize(size.cols, size.rows);
    return { terminalId, shell: terminal.shell, cwd: terminal.cwd, backlog: terminal.backlog };
  };

  const start = ({ cwd, cols, rows }: { cwd: string; cols: number; rows: number }): TerminalView => {
    if (running.size >= TERMINAL_LIMIT)
      throw new LarkCodeError(t`${TERMINAL_LIMIT} terminals are open, the most a window runs. Close one first.`);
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
        t`The terminal couldn't start ${shell.file}: ${err instanceof Error ? err.message : String(err)}`,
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
      if (running.get(terminal.terminalId) !== terminal) return;
      terminal.backlog = keepEnd(terminal.backlog + data, TERMINAL_BACKLOG_LIMIT);
      terminal.pending += data;
      terminal.flushTimer ??= setTimeout(() => flush(terminal), flushDelayMs);
    });
    const exitListener = pty.onExit(({ exitCode }) => end(terminal, exitCode));
    terminal.stopListening = () => {
      dataListener.dispose();
      exitListener.dispose();
    };
    running.set(terminal.terminalId, terminal);
    return { terminalId: terminal.terminalId, shell: terminal.shell, cwd, backlog: "" };
  };

  return {
    open({ cwd, cols, rows, terminalId }) {
      for (const terminal of [...running.values()]) if (terminal.cwd !== cwd) kill(terminal.terminalId);
      return terminalId === undefined ? start({ cwd, cols, rows }) : reattach(terminalId, { cols, rows });
    },
    list(cwd) {
      return [...running.values()]
        .filter((terminal) => terminal.cwd === cwd)
        .map(({ terminalId, shell }) => ({ terminalId, shell }));
    },
    outputs(cwd) {
      return [...running.values()]
        .filter((terminal) => terminal.cwd === cwd)
        .map(({ pty, backlog }, i) => ({ name: t`Terminal ${i + 1}`, pid: pty.pid, output: backlog }));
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
