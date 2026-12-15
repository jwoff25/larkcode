// Names the stock Electron.app "LarkCode" so the Dock says LarkCode when the app runs from source (macOS only). The
// logic is in src/build/dev-app-name.ts (tested there); Node 22.18+ runs that TypeScript file directly.
import { execFileSync } from "node:child_process";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { appBundleOf, renameBundle } from "./src/build/dev-app-name.ts";

if (process.platform === "darwin") {
  const binary = createRequire(import.meta.url)("electron");
  const bundle = typeof binary === "string" ? appBundleOf(binary) : undefined;
  if (!bundle) {
    console.warn(`Couldn't find Electron.app from ${binary}; the Dock will say "Electron".`);
  } else {
    const plistPath = join(bundle, "Contents", "Info.plist");
    const plist = readFileSync(plistPath, "utf8");
    const renamed = renameBundle(plist, "LarkCode");
    if (renamed !== plist) {
      writeFileSync(plistPath, renamed);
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
  }
}
