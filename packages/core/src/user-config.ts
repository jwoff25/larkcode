import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The user's own LarkCode folder, outside every project: `$LARKCODE_CONFIG_DIR` if set, else `%APPDATA%\LarkCode` on
 * Windows and `$XDG_CONFIG_HOME/larkcode` (default `~/.config/larkcode`) elsewhere. It holds the endpoints the user
 * allowed and the API keys saved with `stepwise keys`, so a project can never change them.
 */
export function userConfigDir(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (env.LARKCODE_CONFIG_DIR) return env.LARKCODE_CONFIG_DIR;
  return platform === "win32"
    ? join(env.APPDATA ?? join(home, "AppData", "Roaming"), "LarkCode")
    : join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "larkcode");
}
