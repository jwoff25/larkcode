import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { isMacSignedBuild, startUpdates, type UpdatePrompts, type Updater, updatePolicy } from "./updates.js";

describe("updatePolicy", () => {
  const installed = { isPackaged: true, platform: "darwin" as const, env: {}, hasUpdateFeed: true, isMacSigned: true };

  it("checks in installed builds on macOS, Windows and the Linux AppImage", () => {
    expect(updatePolicy(installed)).toEqual({ check: true });
    expect(updatePolicy({ ...installed, platform: "win32" })).toEqual({ check: true });
    expect(updatePolicy({ ...installed, platform: "linux", env: { APPIMAGE: "/apps/LarkCode.AppImage" } })).toEqual({
      check: true,
    });
  });

  it.each([
    ["a development build", { ...installed, isPackaged: false }, "development build"],
    ["updates switched off", { ...installed, env: { LARKCODE_DISABLE_UPDATES: "1" } }, "switched off"],
    ["a Linux package", { ...installed, platform: "linux" as const }, "installed from a package"],
    ["an unsigned macOS app", { ...installed, isMacSigned: false }, "can't update itself"],
    ["a build without a release channel", { ...installed, hasUpdateFeed: false }, "wasn't made for a release channel"],
  ])("doesn't check in %s", (_label, options, reason) => {
    const policy = updatePolicy(options);
    expect(policy.check).toBe(false);
    expect(policy.check === false && policy.reason).toContain(reason);
  });
});

describe("isMacSignedBuild", () => {
  it("reads what the build wrote, taking a missing value as unsigned", () => {
    expect(isMacSignedBuild('{"name":"larkcode","isMacSigned":true}')).toBe(true);
    expect(isMacSignedBuild('{"name":"larkcode"}')).toBe(false);
  });
});

function fakeUpdater(result: Awaited<ReturnType<Updater["checkForUpdates"]>> | Error = null) {
  const events = new EventEmitter();
  const updater = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checkForUpdates: vi.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    }),
    quitAndInstall: vi.fn(),
    on: (event: string, listener: (...args: unknown[]) => void) => events.on(event, listener),
  };
  return { updater: updater as Updater & typeof updater, events };
}

function prompts(restart = true) {
  return {
    confirmRestart: vi.fn(async (_version: string) => restart),
    inform: vi.fn(async (_message: string) => {}),
    log: vi.fn((_message: string) => {}),
  } satisfies UpdatePrompts;
}

describe("startUpdates", () => {
  it("checks on start, downloads in the background and restarts when the user agrees", async () => {
    const { updater, events } = fakeUpdater();
    const ui = prompts(true);
    startUpdates({ updater, policy: { check: true }, prompts: ui, currentVersion: "0.1.0" });

    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    expect(updater.autoDownload).toBe(true);
    events.emit("update-downloaded", { version: "0.2.0" });
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledOnce());
    expect(ui.confirmRestart).toHaveBeenCalledWith("0.2.0");
  });

  it("leaves the update for the next quit when the user says later", async () => {
    const { updater, events } = fakeUpdater();
    const ui = prompts(false);
    startUpdates({ updater, policy: { check: true }, prompts: ui, currentVersion: "0.1.0" });

    events.emit("update-downloaded", { version: "0.2.0" });
    await vi.waitFor(() => expect(ui.confirmRestart).toHaveBeenCalled());
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(updater.autoInstallOnAppQuit).toBe(true);
  });

  it("only logs a failed background check", async () => {
    const { updater, events } = fakeUpdater(new Error("offline"));
    const ui = prompts();
    startUpdates({ updater, policy: { check: true }, prompts: ui, currentVersion: "0.1.0" });
    events.emit("error", new Error("bad signature"));

    await vi.waitFor(() => expect(ui.log).toHaveBeenCalledWith("Couldn't check for updates: offline"));
    expect(ui.log).toHaveBeenCalledWith("Update failed: bad signature");
    expect(ui.inform).not.toHaveBeenCalled();
  });

  it("answers Check for Updates… with what it found", async () => {
    const upToDate = prompts();
    await startUpdates({
      updater: fakeUpdater({ isUpdateAvailable: false, updateInfo: { version: "0.1.0" } }).updater,
      policy: { check: true },
      prompts: upToDate,
      currentVersion: "0.1.0",
    }).checkNow();
    expect(upToDate.inform).toHaveBeenCalledWith("LarkCode 0.1.0 is the latest version.");

    const newer = prompts();
    await startUpdates({
      updater: fakeUpdater({ isUpdateAvailable: true, updateInfo: { version: "0.2.0" } }).updater,
      policy: { check: true },
      prompts: newer,
      currentVersion: "0.1.0",
    }).checkNow();
    expect(newer.inform).toHaveBeenCalledWith(expect.stringContaining("LarkCode 0.2.0 is downloading"));
  });

  it("explains why it can't update instead of checking", async () => {
    const { updater } = fakeUpdater();
    const ui = prompts();
    const updates = startUpdates({
      updater,
      policy: { check: false, reason: "This is a development build; it doesn't update itself." },
      prompts: ui,
      currentVersion: "0.1.0",
    });
    await updates.checkNow();

    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(ui.inform).toHaveBeenCalledWith("This is a development build; it doesn't update itself.");
  });
});
