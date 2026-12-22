import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fileLog,
  LOG_FILE_MAX_BYTES,
  type PageConsoleMessage,
  RELOAD_COOLDOWN_MS,
  type RenderProcessGone,
  type WatchedContents,
  watchRenderer,
} from "./renderer-watch.js";

function fakeContents() {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  return {
    on: ((event: string, listener: (...args: never[]) => void) =>
      handlers.set(event, listener as (...args: unknown[]) => void)) as WatchedContents["on"],
    reload: vi.fn(),
    isDestroyed: () => false,
    crash: (details: RenderProcessGone) => handlers.get("render-process-gone")?.({}, details),
    consoleMessage: (message: PageConsoleMessage) => handlers.get("console-message")?.(message),
    emit: (event: string) => handlers.get(event)?.(),
  };
}

describe("watchRenderer", () => {
  it("reloads a window whose page crashed, and logs why", () => {
    const contents = fakeContents();
    const lines: string[] = [];
    watchRenderer(contents, { write: (line) => lines.push(line) }, () => 1_000);

    contents.crash({ reason: "oom", exitCode: 133 });

    expect(contents.reload).toHaveBeenCalledOnce();
    expect(lines).toEqual(["window page process ended: oom (exit code 133)", "reloading the window"]);
  });

  it("doesn't reload after a clean exit, or a second crash within a minute of reloading", () => {
    const contents = fakeContents();
    const lines: string[] = [];
    let time = 0;
    watchRenderer(contents, { write: (line) => lines.push(line) }, () => time);

    contents.crash({ reason: "clean-exit", exitCode: 0 });
    expect(contents.reload).not.toHaveBeenCalled();

    contents.crash({ reason: "crashed", exitCode: 11 });
    time = RELOAD_COOLDOWN_MS - 1;
    contents.crash({ reason: "crashed", exitCode: 11 });
    expect(contents.reload).toHaveBeenCalledOnce();
    expect(lines.at(-1)).toMatch(/not reloading/);

    time = RELOAD_COOLDOWN_MS + 1;
    contents.crash({ reason: "crashed", exitCode: 11 });
    expect(contents.reload).toHaveBeenCalledTimes(2);
  });

  it("logs the page's errors and when it stops responding, but not its other messages", () => {
    const contents = fakeContents();
    const lines: string[] = [];
    watchRenderer(contents, { write: (line) => lines.push(line) });

    contents.consoleMessage({ level: "info", message: "ready", lineNumber: 1, sourceId: "app.js" });
    contents.consoleMessage({
      level: "error",
      message: "TypeError: x is undefined",
      lineNumber: 12,
      sourceId: "app.js",
    });
    contents.emit("unresponsive");

    expect(lines).toEqual(["page error: TypeError: x is undefined (app.js:12)", "window stopped responding"]);
  });
});

describe("fileLog", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("appends timestamped lines, making the folder, and moves a full log aside", () => {
    const dir = mkdtempSync(join(tmpdir(), "larkcode-log-"));
    dirs.push(dir);
    const file = join(dir, "logs", "larkcode.log");
    const log = fileLog(
      () => file,
      () => new Date("2026-12-22T09:47:00.000Z"),
    );

    log.write("first");
    expect(readFileSync(file, "utf8")).toBe("2026-12-22T09:47:00.000Z first\n");

    writeFileSync(file, "x".repeat(LOG_FILE_MAX_BYTES + 1));
    log.write("second");
    expect(readFileSync(file, "utf8")).toBe("2026-12-22T09:47:00.000Z second\n");
    expect(readFileSync(`${file}.old`, "utf8").length).toBe(LOG_FILE_MAX_BYTES + 1);
  });

  it("never throws when the log can't be written", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = fileLog(() => {
      throw new Error("no logs folder yet");
    });
    expect(() => log.write("line")).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
