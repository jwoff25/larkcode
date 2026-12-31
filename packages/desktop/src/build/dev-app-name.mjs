/**
 * Makes LarkCode's own app out of the stock Electron.app for runs from source (`pnpm desktop`, `pnpm dev`, `pnpm start`).
 * macOS takes the name in the app switcher and the menu bar from the bundle's Info.plist, and the one in the Dock from
 * the bundle's file name; `app.setName` changes neither. So the app runs from a copy called LarkCode.app. It also gets
 * an ID of its own: with Electron's, macOS shares one notification switch between every Electron run from source, calls
 * it "Electron", and opens any one of them when a notification is clicked. A packaged app has its own Info.plist from
 * electron-builder.
 *
 * Plain JavaScript (types in dev-app-name.d.mts) so every Node 22 runs it, without type stripping.
 */

/** The app ID of a LarkCode run from source: not the installed app's, so both can be on one Mac. */
export const SOURCE_APP_ID = "dev.larkcode.desktop.source";

/** The bundle keys macOS reads the app's name from. */
const NAME_KEYS = ["CFBundleName", "CFBundleDisplayName"];

/** @param {string} text */
function escapeXml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Returns the Info.plist XML with the bundle's name set to `name` and its ID to `id`, and with `iconFile` (a file in
 * its Resources folder) its icon: each key's value replaced, or added when missing. Leaves the rest of the file alone.
 */
export function renameBundle(plist, name, id, iconFile) {
  const values = [
    ...NAME_KEYS.map((key) => [key, name]),
    ["CFBundleIdentifier", id],
    ...(iconFile ? [["CFBundleIconFile", iconFile]] : []),
  ];
  let result = plist;
  for (const [key, text] of values) {
    const value = `<string>${escapeXml(text)}</string>`;
    const pattern = new RegExp(`(<key>${key}</key>\\s*)<string>[^<]*</string>`);
    if (pattern.test(result)) {
      result = result.replace(pattern, `$1${value}`);
    } else {
      const dictStart = result.indexOf("<dict>");
      if (dictStart === -1) throw new Error("Info.plist has no <dict> to add the app name to");
      const at = dictStart + "<dict>".length;
      result = `${result.slice(0, at)}\n\t<key>${key}</key>\n\t${value}${result.slice(at)}`;
    }
  }
  return result;
}

/** The LarkCode.app made from the Electron.app at `electronApp`, beside it: a new Electron comes without one. */
export function sourceAppOf(electronApp) {
  return electronApp.replace(/[^/]+\.app$/, "LarkCode.app");
}

/** The Electron.app bundle folder, from the path of the binary inside it (`.../Electron.app/Contents/MacOS/Electron`). */
export function appBundleOf(binaryPath) {
  const match = binaryPath.match(/^(.*\.app)\/Contents\/MacOS\/[^/]+$/);
  return match?.[1];
}
