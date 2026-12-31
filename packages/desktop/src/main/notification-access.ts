import { APP_ID } from "../build/builder-config.js";
import { SOURCE_APP_ID } from "../build/dev-app-name.mjs";

/** The address of the OS's settings page for the app's notifications; undefined where there is none to open. */
export function notificationSettingsUrl(platform: NodeJS.Platform, isPackaged: boolean): string | undefined {
  if (platform === "win32") return "ms-settings:notifications";
  if (platform !== "darwin") return undefined;
  const id = isPackaged ? APP_ID : SOURCE_APP_ID;
  return `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${id}`;
}

/** What `createNotificationAccess` needs from the app. */
export interface NotificationAccessHost {
  /** Has the OS ask the user to allow notifications. The OS asks only once; later calls show nothing. */
  requestPermission: () => void;
  isAppFocused: () => boolean;
  /** Tells the user that notifications are off, and offers the OS's settings. */
  explain: () => void;
  /** Whether the user was ever told, also in an earlier run. */
  wasTold: () => boolean;
  markTold: () => void;
}

/** Gets the user's permission for notifications, and tells them once when the OS refuses to show one. */
export interface NotificationAccess {
  /** A step started. Asks now, while the user is in the app: asking with the first notification would lose it. */
  stepStarted(): void;
  /** The OS refused a notification. */
  refused(): void;
  /** One of the app's windows got the focus. */
  focused(): void;
}

export function createNotificationAccess(host: NotificationAccessHost): NotificationAccess {
  let hasAsked = false;
  let isWaitingToTell = false;
  const tell = (): void => {
    if (!isWaitingToTell || !host.isAppFocused()) return;
    isWaitingToTell = false;
    host.markTold();
    host.explain();
  };
  return {
    stepStarted: () => {
      if (hasAsked) return;
      hasAsked = true;
      host.requestPermission();
    },
    refused: () => {
      if (host.wasTold()) return;
      isWaitingToTell = true;
      tell();
    },
    focused: tell,
  };
}
