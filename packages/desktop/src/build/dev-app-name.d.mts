/** Returns the Info.plist XML with the bundle's name (CFBundleName, CFBundleDisplayName) set to `name`. */
export function renameBundle(plist: string, name: string): string;
/** The Electron.app bundle folder, from the path of the binary inside it. */
export function appBundleOf(binaryPath: string): string | undefined;
