import { describe, expect, it } from "vitest";
import { appBundleOf, renameBundle } from "./dev-app-name.mjs";

const ELECTRON_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>Electron</string>
	<key>CFBundleExecutable</key>
	<string>Electron</string>
	<key>CFBundleName</key>
	<string>Electron</string>
</dict>
</plist>`;

describe("renameBundle", () => {
  it("renames the bundle but not the executable", () => {
    const renamed = renameBundle(ELECTRON_PLIST, "LarkCode");
    expect(renamed).toContain("<key>CFBundleName</key>\n\t<string>LarkCode</string>");
    expect(renamed).toContain("<key>CFBundleDisplayName</key>\n\t<string>LarkCode</string>");
    expect(renamed).toContain("<key>CFBundleExecutable</key>\n\t<string>Electron</string>");
  });

  it("adds a display name when the plist has none", () => {
    const plist = ELECTRON_PLIST.replace("\t<key>CFBundleDisplayName</key>\n\t<string>Electron</string>\n", "");
    const renamed = renameBundle(plist, "LarkCode");
    expect(renamed).toContain("<key>CFBundleDisplayName</key>\n\t<string>LarkCode</string>");
    expect(renamed).toContain("<key>CFBundleName</key>\n\t<string>LarkCode</string>");
  });

  it("changes nothing the second time", () => {
    const once = renameBundle(ELECTRON_PLIST, "LarkCode");
    expect(renameBundle(once, "LarkCode")).toBe(once);
  });

  it("refuses a file that isn't a plist dictionary", () => {
    expect(() => renameBundle("<plist/>", "LarkCode")).toThrow(/no <dict>/);
  });
});

describe("appBundleOf", () => {
  it("finds the .app folder around the macOS binary", () => {
    expect(appBundleOf("/x/electron/dist/Electron.app/Contents/MacOS/Electron")).toBe("/x/electron/dist/Electron.app");
  });

  it("returns nothing for a Linux or Windows binary", () => {
    expect(appBundleOf("/x/electron/dist/electron")).toBeUndefined();
  });
});
