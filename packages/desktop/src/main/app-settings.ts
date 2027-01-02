import { readFile, stat, writeFile } from "node:fs/promises";
import { apiKeyEnvNames, LarkCodeError, type UserKeyStore, withSavedKeys } from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { DEFAULT_API_KEY_ENV } from "@larkcode/providers";
import type { ApiKeysView, MethodHandlers } from "@larkcode/rpc";
import { type Config, LAYOUT_FILE_VERSION, LayoutFileSchema, MAX_LAYOUT_FILE_BYTES } from "@larkcode/schema";
import type { ApiKeyStore } from "./api-key-store.js";

type Env = Readonly<Record<string, string | undefined>>;

/** The variables every provider reads by default, in the order the API keys dialog lists them. */
const DEFAULT_KEY_NAMES = [...new Set(Object.values(DEFAULT_API_KEY_ENV))].filter(
  (name): name is string => name !== undefined,
);

/**
 * The environment models run with: the app's own environment, plus keys saved with `larkcode keys set` where it has
 * none, with keys saved in the app taking precedence over both.
 */
export async function modelEnv(baseEnv: Env, keys: ApiKeyStore, cliKeys: UserKeyStore): Promise<Env> {
  const [cliSaved, appSaved] = await Promise.all([cliKeys.read(), keys.env()]);
  return { ...withSavedKeys(baseEnv, cliSaved), ...appSaved };
}

/** What the API keys handlers need from the window. */
export interface ApiKeyHandlerOptions {
  keys: ApiKeyStore;
  /** Keys saved from the command line (`larkcode keys set`), which the app uses too. */
  cliKeys: UserKeyStore;
  /** The environment the app was started from. */
  baseEnv: Env;
  /** The open project's config, if a set-up project is open, for the key variables its models name. */
  projectConfig: () => Promise<Config | undefined>;
}

/** `app.listApiKeys`, `app.saveApiKey` and `app.removeApiKey`. Key values go in, never out. */
export function createApiKeyHandlers(
  options: ApiKeyHandlerOptions,
): MethodHandlers<"app.listApiKeys" | "app.saveApiKey" | "app.removeApiKey"> {
  const { keys, baseEnv } = options;

  const view = async (): Promise<ApiKeysView> => {
    const [saved, cliSaved, config] = await Promise.all([
      keys.names(),
      options.cliKeys.read(),
      options.projectConfig(),
    ]);
    const projectNames = config ? apiKeyEnvNames(config) : [];
    const others = [...new Set([...projectNames, ...saved, ...Object.keys(cliSaved)])]
      .filter((name) => !DEFAULT_KEY_NAMES.includes(name))
      .sort();
    return {
      canSave: keys.canSave(),
      keys: [...DEFAULT_KEY_NAMES, ...others].map((name) => ({
        name,
        saved: saved.includes(name),
        inEnvironment: (baseEnv[name]?.trim() ?? "") !== "",
        inKeysFile: name in cliSaved,
      })),
    };
  };

  return {
    "app.listApiKeys": view,
    "app.saveApiKey": async ({ name, value }) => {
      await keys.save(name, value);
      return view();
    },
    "app.removeApiKey": async ({ name }) => {
      await keys.remove(name);
      return view();
    },
  };
}

/** The host's file dialogs for layout files. */
export interface LayoutFileDialogs {
  /** Asks where to save; resolves with the path, or undefined when the user cancels. */
  chooseSavePath(defaultName: string): Promise<string | undefined>;
  /** Asks which file to open; resolves with the path, or undefined when the user cancels. */
  chooseOpenPath(): Promise<string | undefined>;
}

/** `app.exportLayout` and `app.importLayout`: share a panel layout as a small JSON file. */
export function createLayoutFileHandlers(
  dialogs: LayoutFileDialogs,
): MethodHandlers<"app.exportLayout" | "app.importLayout"> {
  return {
    "app.exportLayout": async ({ name, dock }) => {
      const path = await dialogs.chooseSavePath(`${fileNameFor(name)}.larkcode-layout.json`);
      if (path === undefined) return { path: null };
      const file = LayoutFileSchema.parse({ larkcodeLayout: LAYOUT_FILE_VERSION, name, dock });
      await writeFile(path, `${JSON.stringify(file, null, 2)}\n`, "utf8");
      return { path };
    },
    "app.importLayout": async () => {
      const path = await dialogs.chooseOpenPath();
      if (path === undefined) return null;
      if ((await stat(path)).size > MAX_LAYOUT_FILE_BYTES) {
        throw new LarkCodeError(t`${path} is too big to be a LarkCode layout.`);
      }
      const parsed = LayoutFileSchema.safeParse(safeJson(await readFile(path, "utf8")));
      if (!parsed.success) {
        throw new LarkCodeError(t`${path} isn't a LarkCode layout file. Export one from Layout → Export… first.`);
      }
      return parsed.data;
    },
  };
}

/** A file name made from a layout's name: letters, digits and dashes. */
function fileNameFor(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "layout" : slug.slice(0, 50);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON: the schema check that follows reports it.
    return undefined;
  }
}
