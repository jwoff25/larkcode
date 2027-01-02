/**
 * Auto-update from GitHub Releases (electron-updater). The decisions live here, away from Electron, so they can be
 * tested; `index.ts` passes in the real updater and dialogs.
 */

import { t } from "@larkcode/i18n";
import { z } from "zod";

const BuildInfoSchema = z.object({ isMacSigned: z.boolean().default(false) });

/** Whether the build that wrote `packageJson` (the packaged app's package.json) signed the macOS app. */
export function isMacSignedBuild(packageJson: string): boolean {
  return BuildInfoSchema.parse(JSON.parse(packageJson)).isMacSigned;
}

/** Whether this copy of the app should look for updates, and if not, why. */
export type UpdatePolicy = { check: true } | { check: false; reason: string };

/** Decides whether to check for updates: only installed builds can update themselves. */
export function updatePolicy(options: {
  isPackaged: boolean;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  /** Whether the build says where to look for updates (`app-update.yml`, written when a release repository is set). */
  hasUpdateFeed: boolean;
  /** Whether the macOS app is signed with a developer's certificate (`isMacSignedBuild`). */
  isMacSigned: boolean;
}): UpdatePolicy {
  const { isPackaged, platform, env } = options;
  if (!isPackaged) return { check: false, reason: t`This is a development build; it doesn't update itself.` };
  if (!options.hasUpdateFeed) {
    return { check: false, reason: t`This build wasn't made for a release channel, so it doesn't update itself.` };
  }
  if (env.LARKCODE_DISABLE_UPDATES === "1") {
    return { check: false, reason: t`Updates are switched off (LARKCODE_DISABLE_UPDATES=1).` };
  }
  // macOS only replaces an app with one signed by the same developer.
  if (platform === "darwin" && !options.isMacSigned) {
    return {
      check: false,
      reason: t`This copy isn't signed by Apple, so it can't update itself. Download the latest version to update it.`,
    };
  }
  // On Linux only the AppImage replaces itself; a .deb is updated by installing the new package.
  if (platform === "linux" && !env.APPIMAGE) {
    return {
      check: false,
      reason: t`This copy was installed from a package. Install the new release's package to update it.`,
    };
  }
  return { check: true };
}

/** The part of electron-updater's `autoUpdater` this module uses. */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>;
  quitAndInstall(): void;
  on(event: "update-downloaded", listener: (info: { version: string }) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

/** How the update flow talks to the user. */
export interface UpdatePrompts {
  /** Asks whether to restart now to finish an update; resolves true to restart. */
  confirmRestart(version: string): Promise<boolean>;
  /** Tells the user something after they asked to check. */
  inform(message: string): Promise<void>;
  /** Records a problem (never shown unless the user asked to check). */
  log(message: string): void;
}

/** Starts the update flow and returns `checkNow`, for the Check for Updates… menu item. */
export function startUpdates(options: {
  updater: Updater;
  policy: UpdatePolicy;
  prompts: UpdatePrompts;
  /** The running version, for the "up to date" message. */
  currentVersion: string;
}): { checkNow(): Promise<void> } {
  const { updater, policy, prompts } = options;
  let asking = false;

  if (policy.check) {
    // Download in the background; install when the user agrees, or on the next quit.
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.on("update-downloaded", (info) => {
      if (asking) return;
      asking = true;
      void prompts
        .confirmRestart(info.version)
        .then((restart) => {
          if (restart) updater.quitAndInstall();
        })
        .finally(() => {
          asking = false;
        });
    });
    updater.on("error", (error) => prompts.log(t`Update failed: ${error.message}`));
    updater.checkForUpdates().catch((err: unknown) => prompts.log(t`Couldn't check for updates: ${messageOf(err)}`));
  }

  return {
    async checkNow() {
      if (!policy.check) return prompts.inform(policy.reason);
      try {
        const result = await updater.checkForUpdates();
        if (result?.isUpdateAvailable) {
          return prompts.inform(
            t`LarkCode ${result.updateInfo.version} is downloading. You'll be asked to restart when it's ready.`,
          );
        }
        return prompts.inform(t`LarkCode ${options.currentVersion} is the latest version.`);
      } catch (err) {
        return prompts.inform(t`Couldn't check for updates: ${messageOf(err)}`);
      }
    },
  };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
