import { CLI } from "./ja/cli.js";
import { CORE } from "./ja/core.js";
import { DESKTOP } from "./ja/desktop.js";
import { HELP } from "./ja/help.js";
import { SHARED } from "./ja/shared.js";
import { UI } from "./ja/ui.js";

/** LarkCode's text in Japanese, a file for each part of the app. A text used in several parts is in the first. */
export const JAPANESE: Readonly<Record<string, string>> = { ...UI, ...DESKTOP, ...CORE, ...SHARED, ...CLI, ...HELP };
