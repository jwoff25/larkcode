/** The app ID (CFBundleIdentifier) of a LarkCode run from source. */
export const SOURCE_APP_ID: string;
/** Returns the Info.plist XML with the bundle's name and ID set to `name` and `id`, and its icon to `iconFile` if given. */
export function renameBundle(plist: string, name: string, id: string, iconFile?: string): string;
/** The LarkCode.app made from the Electron.app at `electronApp`, beside it. */
export function sourceAppOf(electronApp: string): string;
/** The Electron.app bundle folder, from the path of the binary inside it. */
export function appBundleOf(binaryPath: string): string | undefined;
