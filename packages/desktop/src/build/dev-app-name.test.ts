import { describe, expect, it } from "vitest";
import { appBundleOf, renameBundle, SOURCE_APP_ID, sourceAppOf } from "./dev-app-name.mjs";

const ELECTRON_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>Electron</string>
	<key>CFBundleExecutable</key>
	<string>Electron</string>
	<key>CFBundleIdentifier</key>
	<string>com.github.Electron</string>
	<key>CFBundleName</key>
	<string>Electron</string>
</dict>
</plist>`;

describe("renameBundle", () => {
  it("renames the bundle but not the executable", () => {
    const renamed = renameBundle(ELECTRON_PLIST, "LarkCode", SOURCE_APP_ID);
    expect(renamed).toContain("<key>CFBundleName</key>\n\t<string>LarkCode</string>");
    expect(renamed).toContain("<key>CFBundleDisplayName</key>\n\t<string>LarkCode</string>");
    expect(renamed).toContain("<key>CFBundleExecutable</key>\n\t<string>Electron</string>");
  });

  it("gives the bundle its own ID, so macOS doesn't take it for another Electron", () => {
    const renamed = renameBundle(ELECTRON_PLIST, "LarkCode", SOURCE_APP_ID);
    expect(renamed).toContain(`<key>CFBundleIdentifier</key>\n\t<string>${SOURCE_APP_ID}</string>`);
    expect(renamed).not.toContain("com.github.Electron");
  });

  it("points the bundle at another icon only when given one", () => {
    const plist = ELECTRON_PLIST.replace(
      "<dict>",
      "<dict>\n\t<key>CFBundleIconFile</key>\n\t<string>electron.icns</string>",
    );
    expect(renameBundle(plist, "LarkCode", SOURCE_APP_ID, "larkcode.icns")).toContain(
      "<key>CFBundleIconFile</key>\n\t<string>larkcode.icns</string>",
    );
    expect(renameBundle(plist, "LarkCode", SOURCE_APP_ID)).toContain("<string>electron.icns</string>");
  });

  it("adds a display name when the plist has none", () => {
    const plist = ELECTRON_PLIST.replace("\t<key>CFBundleDisplayName</key>\n\t<string>Electron</string>\n", "");
    const renamed = renameBundle(plist, "LarkCode", SOURCE_APP_ID);
    expect(renamed).toContain("<key>CFBundleDisplayName</key>\n\t<string>LarkCode</string>");
    expect(renamed).toContain("<key>CFBundleName</key>\n\t<string>LarkCode</string>");
  });

  it("gives a renamed bundle its old name and ID back", () => {
    const renamed = renameBundle(ELECTRON_PLIST, "LarkCode", SOURCE_APP_ID);
    expect(renameBundle(renamed, "Electron", "com.github.Electron")).toBe(ELECTRON_PLIST);
  });

  it("changes nothing the second time", () => {
    const once = renameBundle(ELECTRON_PLIST, "LarkCode", SOURCE_APP_ID);
    expect(renameBundle(once, "LarkCode", SOURCE_APP_ID)).toBe(once);
  });

  it("refuses a file that isn't a plist dictionary", () => {
    expect(() => renameBundle("<plist/>", "LarkCode", SOURCE_APP_ID)).toThrow(/no <dict>/);
  });
});

describe("sourceAppOf", () => {
  it("puts LarkCode.app beside Electron.app, as the Dock shows the file's name", () => {
    expect(sourceAppOf("/x/electron/dist/Electron.app")).toBe("/x/electron/dist/LarkCode.app");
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
