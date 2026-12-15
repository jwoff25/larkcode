/**
 * Names the stock Electron.app "LarkCode" for runs from source (`pnpm desktop`, `pnpm dev`, `pnpm start`). macOS takes
 * the name in the Dock, the app switcher and the menu bar from the bundle's Info.plist, which `app.setName` can't
 * change, so without this the Dock says "Electron". A packaged app has its own Info.plist from electron-builder.
 *
 * Plain JavaScript (types in dev-app-name.d.mts) so every Node 22 runs it, without type stripping.
 */

/** The bundle keys macOS reads the app's name from. */
const NAME_KEYS = ["CFBundleName", "CFBundleDisplayName"];

/** @param {string} text */
function escapeXml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Returns the Info.plist XML with the bundle's name set to `name`: each name key's value replaced, and
 * CFBundleDisplayName added when missing. Leaves the rest of the file alone.
 */
export function renameBundle(plist, name) {
  const value = `<string>${escapeXml(name)}</string>`;
  let result = plist;
  for (const key of NAME_KEYS) {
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

/** The Electron.app bundle folder, from the path of the binary inside it (`.../Electron.app/Contents/MacOS/Electron`). */
export function appBundleOf(binaryPath) {
  const match = binaryPath.match(/^(.*\.app)\/Contents\/MacOS\/[^/]+$/);
  return match?.[1];
}
