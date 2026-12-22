import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

/** Why a window's page process ended, as Electron's `render-process-gone` reports it. */
export interface RenderProcessGone {
  reason: string;
  exitCode: number;
}

/** A console message from a window's page, as Electron's `console-message` reports it. */
export interface PageConsoleMessage {
  level: string;
  message: string;
  lineNumber: number;
  sourceId: string;
}

/** The part of a window's `webContents` the watch uses (Electron's own, or a fake in tests). */
export interface WatchedContents {
  on(event: "render-process-gone", listener: (event: unknown, details: RenderProcessGone) => void): unknown;
  on(event: "console-message", listener: (event: PageConsoleMessage) => void): unknown;
  on(event: "unresponsive" | "responsive", listener: () => void): unknown;
  reload(): void;
  isDestroyed(): boolean;
}

/** A line-per-entry log the watch writes to. */
export interface AppLog {
  write(line: string): void;
}

/** How soon after one reload a second crash stops reloading, so a page that crashes as it loads can't loop. */
export const RELOAD_COOLDOWN_MS = 60_000;

/**
 * Keeps a window from staying blank: when its page process dies (a crash, running out of memory, killed by the OS) the
 * page is reloaded, which picks the open project up where it is (the session runs in the main process, so no work is
 * lost). Each crash and every error the page logs goes to `log`, so a blank or broken window leaves a trace to report.
 */
export function watchRenderer(
  contents: WatchedContents,
  log: AppLog,
  now: () => number = Date.now,
): { lastReload: () => number | undefined } {
  let lastReload: number | undefined;
  contents.on("render-process-gone", (_event, { reason, exitCode }) => {
    log.write(`window page process ended: ${reason} (exit code ${exitCode})`);
    if (reason === "clean-exit" || contents.isDestroyed()) return;
    const time = now();
    if (lastReload !== undefined && time - lastReload < RELOAD_COOLDOWN_MS) {
      log.write("not reloading: the page crashed again within a minute of the last reload");
      return;
    }
    lastReload = time;
    log.write("reloading the window");
    contents.reload();
  });
  contents.on("console-message", ({ level, message, lineNumber, sourceId }) => {
    if (level === "error") log.write(`page error: ${message}${sourceId ? ` (${sourceId}:${lineNumber})` : ""}`);
  });
  contents.on("unresponsive", () => log.write("window stopped responding"));
  contents.on("responsive", () => log.write("window responds again"));
  return { lastReload: () => lastReload };
}

/** How big the log file grows before it is moved aside to `<file>.old` and started again. */
export const LOG_FILE_MAX_BYTES = 1_000_000;

/**
 * A log file (at `path()`, asked on each write, as Electron only knows its folders once it starts) of timestamped lines, kept under `LOG_FILE_MAX_BYTES` (the previous one stays as `<file>.old`). Writing
 * never throws: a log that can't be written must not take the app down with it, so failures go to the console.
 */
export function fileLog(path: () => string, now: () => Date = () => new Date()): AppLog {
  return {
    write(line) {
      let file = "the log";
      try {
        file = path();
        mkdirSync(dirname(file), { recursive: true });
        if (fileSize(file) > LOG_FILE_MAX_BYTES) renameSync(file, `${file}.old`);
        appendFileSync(file, `${now().toISOString()} ${line}\n`);
      } catch (err) {
        console.warn(`LarkCode: couldn't write the log ${file}`, err);
      }
    },
  };
}

function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}
