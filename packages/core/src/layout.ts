import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import { defaultLayoutPreset, type LayoutSetting } from "@larkcode/schema";
import { LarkCodeError } from "./errors.js";
import { HarnessStore } from "./store.js";

/** The layout a project uses: the one saved in `config.json`, or the preset that matches its mode. */
export async function readLayout(projectRoot: string): Promise<LayoutSetting> {
  const config = await new HarnessStore(resolve(projectRoot)).readConfig();
  return config.layout ?? { preset: defaultLayoutPreset(config.mode) };
}

/**
 * Saves the desktop app's panel layout to `config.json`, so it travels with the project (and can be committed and
 * shared). Works in any phase: it changes nothing about the session.
 * @throws LarkCodeError when the project has no LarkCode state.
 */
export async function saveLayout(projectRoot: string, layout: LayoutSetting): Promise<void> {
  const store = new HarnessStore(resolve(projectRoot));
  if (!(await store.exists())) {
    throw new LarkCodeError(t`LarkCode isn't set up in ${resolve(projectRoot)}. Set it up in this folder first.`);
  }
  const config = await store.readConfig();
  await store.writeConfig({ ...config, layout });
}
