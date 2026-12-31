import { describe, expect, it, vi } from "vitest";
import { createNotificationAccess, notificationSettingsUrl } from "./notification-access.js";

describe("notificationSettingsUrl", () => {
  it("opens the installed app's own page on macOS, and the source run's when run from source", () => {
    const page = "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=";
    expect(notificationSettingsUrl("darwin", true)).toBe(`${page}dev.larkcode.desktop`);
    expect(notificationSettingsUrl("darwin", false)).toBe(`${page}dev.larkcode.desktop.source`);
  });

  it("opens the notification settings on Windows, and has nothing to open on Linux", () => {
    expect(notificationSettingsUrl("win32", true)).toBe("ms-settings:notifications");
    expect(notificationSettingsUrl("linux", true)).toBeUndefined();
  });
});

describe("createNotificationAccess", () => {
  function setup({ isFocused = false, wasTold = false } = {}) {
    const state = { isFocused, wasTold };
    const requestPermission = vi.fn();
    const explain = vi.fn();
    const access = createNotificationAccess({
      requestPermission,
      explain,
      isAppFocused: () => state.isFocused,
      wasTold: () => state.wasTold,
      markTold: () => {
        state.wasTold = true;
      },
    });
    return { access, state, requestPermission, explain };
  }

  it("asks for permission when the first step starts, and not again", () => {
    const { access, requestPermission } = setup();
    expect(requestPermission).not.toHaveBeenCalled();
    access.stepStarted();
    access.stepStarted();
    expect(requestPermission).toHaveBeenCalledOnce();
  });

  it("says a notification was refused once the user is back, and only once", () => {
    const { access, state, explain } = setup();
    access.refused();
    expect(explain).not.toHaveBeenCalled();
    state.isFocused = true;
    access.focused();
    access.focused();
    access.refused();
    expect(explain).toHaveBeenCalledOnce();
  });

  it("says nothing when no notification was refused, or the user was told in an earlier run", () => {
    const fresh = setup({ isFocused: true });
    fresh.access.focused();
    expect(fresh.explain).not.toHaveBeenCalled();
    const told = setup({ isFocused: true, wasTold: true });
    told.access.refused();
    told.access.focused();
    expect(told.explain).not.toHaveBeenCalled();
  });
});
