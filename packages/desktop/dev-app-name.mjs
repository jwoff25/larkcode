// Makes the LarkCode.app that runs from source on macOS: a copy of the stock Electron.app with LarkCode's name, icon and
// an ID of its own, so the Dock and notifications say LarkCode. electron.vite.config.ts starts it. The logic is in
// src/build/dev-app-name.mjs (tested there), plain JavaScript so any Node 22 runs it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appBundleOf, renameBundle, SOURCE_APP_ID, sourceAppOf } from "./src/build/dev-app-name.mjs";

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const ICON = fileURLToPath(new URL("build/icon.png", import.meta.url));
const ICON_FILE = "larkcode.icns";

/** Puts LarkCode's icon in the bundle, for notifications: they show the bundle's icon, not the one the app sets. */
function addIcon(bundle) {
  const icon = join(bundle, "Contents", "Resources", ICON_FILE);
  if (existsSync(icon)) return true;
  try {
    // sips can't write an .icns as large as the 1024 px original.
    execFileSync("sips", ["-z", "512", "512", "-s", "format", "icns", ICON, "--out", icon], { stdio: "ignore" });
  } catch {
    // Reported below, as sips can also fail without an exit code.
  }
  if (existsSync(icon)) return true;
  console.warn("Couldn't set LarkCode's icon; notifications will show Electron's.");
  return false;
}

/** Sets the bundle's name, ID and icon. Changes nothing when they are right already. */
function brand(bundle, name, id, iconFile) {
  const plistPath = join(bundle, "Contents", "Info.plist");
  const plist = readFileSync(plistPath, "utf8");
  const renamed = renameBundle(plist, name, id, iconFile);
  if (renamed === plist) return;
  writeFileSync(plistPath, renamed);
  // Editing Info.plist breaks the signature; sign it again locally (ad hoc) so macOS keeps opening it.
  try {
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "ignore" });
  } catch {
    console.warn(`Couldn't re-sign ${bundle}; if the app won't open, run: pnpm install --force`);
  }
  // A new modification time makes Launch Services read the new name.
  const now = new Date();
  utimesSync(bundle, now, now);
}

/** macOS refuses notifications, without asking the user, from a re-signed app Launch Services hasn't seen since. */
function register(bundle) {
  try {
    execFileSync(LSREGISTER, ["-f", bundle], { stdio: "ignore" });
  } catch {
    console.warn(`Couldn't register ${bundle} with macOS; it may not show LarkCode's notifications.`);
  }
}

/**
 * Copies Electron.app to `app` and makes it LarkCode's. The copy is made in a folder of its own and moved out last, so a
 * half-made one never runs. It has its final file name from the start, because macOS can keep showing the first one.
 */
function makeSourceApp(electronApp, app) {
  const draftFolder = join(dirname(app), ".larkcode-draft");
  const draft = join(draftFolder, basename(app));
  rmSync(draftFolder, { recursive: true, force: true });
  mkdirSync(draftFolder);
  // -c clones the files on APFS: it takes no time and no space.
  execFileSync("cp", ["-Rc", electronApp, draft], { stdio: "ignore" });
  brandSourceApp(draft);
  renameSync(draft, app);
  rmSync(draftFolder, { recursive: true, force: true });
}

function brandSourceApp(bundle) {
  brand(bundle, "LarkCode", SOURCE_APP_ID, addIcon(bundle) ? ICON_FILE : undefined);
}

/** Gives Electron.app its own name and ID back: older versions of this script changed it instead of a copy. */
function restoreElectron(electronApp) {
  if (!readFileSync(join(electronApp, "Contents", "Info.plist"), "utf8").includes(SOURCE_APP_ID)) return;
  brand(electronApp, "Electron", "com.github.Electron", "electron.icns");
  register(electronApp);
}

if (process.platform === "darwin") {
  const binary = createRequire(import.meta.url)("electron");
  const electronApp = typeof binary === "string" ? appBundleOf(binary) : undefined;
  if (!electronApp) {
    console.warn(`Couldn't find Electron.app from ${binary}; the Dock will say "Electron".`);
  } else {
    const app = sourceAppOf(electronApp);
    try {
      if (existsSync(app)) brandSourceApp(app);
      else makeSourceApp(electronApp, app);
      // Two apps with one ID would have macOS open either of them when a notification is clicked.
      restoreElectron(electronApp);
      register(app);
    } catch (err) {
      console.warn(`Couldn't make ${app}; the Dock may say "Electron". ${err}`);
    }
  }
}
