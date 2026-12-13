import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The lark icon to show while the app runs from source (`pnpm dev`, `pnpm start`, `larkcode app` in a checkout).
 * A packaged app gets its icon from the installer (electron-builder reads build/icon.png), but an unpackaged one runs
 * the stock Electron binary, which shows Electron's logo in the dock, taskbar and window unless told otherwise.
 *
 * `mainDir` is the built main process's folder (out/main); the icon sits two folders up in build/. Returns undefined
 * when packaged, or when the file isn't there, so the caller leaves the icon alone.
 */
export function sourceRunIconPath(
  isPackaged: boolean,
  mainDir: URL,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  if (isPackaged) return undefined;
  const path = fileURLToPath(new URL("../../build/icon.png", mainDir));
  return exists(path) ? path : undefined;
}
