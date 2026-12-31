// Gives the stock Electron.app LarkCode's name, icon and an ID of its own, so the Dock and notifications say LarkCode
// when the app runs from source (macOS only). The
// logic is in src/build/dev-app-name.mjs (tested there), plain JavaScript so any Node 22 runs it.
import { execFileSync } from "node:child_process";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appBundleOf, renameBundle, SOURCE_APP_ID } from "./src/build/dev-app-name.mjs";

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const ICON = fileURLToPath(new URL("build/icon.png", import.meta.url));

if (process.platform === "darwin") {
  const binary = createRequire(import.meta.url)("electron");
  const bundle = typeof binary === "string" ? appBundleOf(binary) : undefined;
  if (!bundle) {
    console.warn(`Couldn't find Electron.app from ${binary}; the Dock will say "Electron".`);
  } else {
    const plistPath = join(bundle, "Contents", "Info.plist");
    const plist = readFileSync(plistPath, "utf8");
    const renamed = renameBundle(plist, "LarkCode", SOURCE_APP_ID);
    if (renamed !== plist) {
      writeFileSync(plistPath, renamed);
      // Notifications show the bundle's icon, not the one the running app sets.
      try {
        const icon = join(bundle, "Contents", "Resources", "electron.icns");
        execFileSync("sips", ["-s", "format", "icns", ICON, "--out", icon], { stdio: "ignore" });
      } catch {
        console.warn("Couldn't set LarkCode's icon; notifications will show Electron's.");
      }
      // Editing Info.plist breaks Electron's signature; sign it again locally (ad hoc) so macOS keeps opening it.
      try {
        execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "ignore" });
      } catch {
        console.warn(`Couldn't re-sign ${bundle}; if the app won't open, run: pnpm install --force`);
      }
      // A new modification time makes Launch Services read the new name.
      const now = new Date();
      utimesSync(bundle, now, now);
    }
    // macOS refuses notifications, without asking the user, from a re-signed app Launch Services hasn't seen since.
    try {
      execFileSync(LSREGISTER, ["-f", bundle], { stdio: "ignore" });
    } catch {
      console.warn("Couldn't register the app with macOS; it may not show LarkCode's notifications.");
    }
  }
}
