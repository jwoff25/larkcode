import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ListedModel, listCatalogModels, type ModelSource } from "@larkcode/providers";
import type { Config, ModelRef, Role } from "@larkcode/schema";
import { z } from "zod";
import { defaultTrustFile, EndpointTrustStore, keyedEndpoint, TRUST_ALL_ENDPOINTS } from "./endpoint-trust.js";
import { withFileLock } from "./file-lock.js";
import { accountModels } from "./model-list.js";
import { atomicWrite } from "./store.js";
import { userConfigDir } from "./user-config.js";

type Env = Readonly<Record<string, string | undefined>>;

/** How long a model's listed window is used before LarkCode asks again. */
const KNOWN_FOR_MS = 7 * 24 * 60 * 60_000;

/** How long LarkCode goes without asking again about a model no list has a window for, or when no list can be read. */
const UNKNOWN_FOR_MS = 60 * 60_000;

/** How long each list may hold up the first request to a model. */
const LOOKUP_TIMEOUT_MS = 6_000;

const WindowsFileSchema = z.object({
  version: z.literal(1),
  /** By provider and server: when its lists were last asked for, and each model's window in tokens. */
  sources: z.record(
    z.string(),
    z.object({ checkedAt: z.iso.datetime(), windows: z.record(z.string(), z.int().positive()) }),
  ),
});
type WindowsFile = z.infer<typeof WindowsFileSchema>;

/** Where keys come from, and test seams. */
export interface ModelWindowOptions {
  env: Env;
  /** Replaces the global `fetch`, for tests. */
  fetch?: typeof globalThis.fetch;
  /** The endpoints the user allowed (see `defaultTrustFile`). */
  trustFile?: string;
  now?: () => Date;
}

/**
 * `config` with the context window of every model that has no `maxContext` of its own: the size its provider lists for
 * it, or models.dev's when the provider doesn't say. Sizes are remembered in the user's LarkCode folder, so a list is
 * read once a week. A model without a listed size stays as it is, for `contextWindowOf` to judge; never throws.
 */
export async function withModelWindows(config: Config, options: ModelWindowOptions): Promise<Config> {
  const now = (options.now?.() ?? new Date()).getTime();
  const file = await readWindows(options.env);
  const stale = new Map<string, ModelSource>();
  for (const ref of modelsToSize(config)) {
    const known = file.sources[sourceKey(ref)];
    const age = known ? now - Date.parse(known.checkedAt) : Number.POSITIVE_INFINITY;
    const isKnown = known !== undefined && Object.hasOwn(known.windows, ref.model);
    if (age > (isKnown ? KNOWN_FOR_MS : UNKNOWN_FOR_MS)) stale.set(sourceKey(ref), ref);
  }
  if (stale.size === 0) return withWindows(config, file);
  const looked = await Promise.all(
    [...stale].map(
      async ([key, source]) => [key, await listedWindows(source, modelsAt(config, key), options)] as const,
    ),
  );
  const add = (current: WindowsFile): WindowsFile => {
    const sources = { ...current.sources };
    for (const [key, windows] of looked) {
      // What was known stays: a list that can't be read now says nothing new.
      sources[key] = { checkedAt: new Date(now).toISOString(), windows: { ...sources[key]?.windows, ...windows } };
    }
    return { version: 1, sources };
  };
  const path = windowsFile(options.env);
  try {
    await withFileLock(path, async () => {
      await atomicWrite(path, `${JSON.stringify(add(await readWindows(options.env)), null, 2)}\n`);
    });
  } catch (err) {
    // Only a cache: the sizes are looked up again next time.
    console.warn("LarkCode: couldn't save the models' context windows", err);
  }
  return withWindows(config, add(file));
}

/** `withModelWindows` from what LarkCode already knows, without asking anyone: for showing sizes. */
export async function withKnownWindows(config: Config, env: Env): Promise<Config> {
  return withWindows(config, await readWindows(env));
}

/** Whether a model's window comes from a list. Ollama's depends on how the server runs it, which no list says. */
function takesListedWindow(ref: ModelRef): boolean {
  return ref.maxContext === undefined && ref.provider !== "ollama";
}

function modelsToSize(config: Config): ModelRef[] {
  return Object.values(config.models).filter(takesListedWindow);
}

/** The names of the config's models from one source. */
function modelsAt(config: Config, key: string): string[] {
  return modelsToSize(config).flatMap((ref) => (sourceKey(ref) === key ? [ref.model] : []));
}

function withWindows(config: Config, { sources }: WindowsFile): Config {
  const models: Partial<Record<Role, ModelRef>> = { ...config.models };
  for (const role of Object.keys(models) as Role[]) {
    const ref = models[role];
    if (!ref || !takesListedWindow(ref)) continue;
    const windows = sources[sourceKey(ref)]?.windows ?? {};
    const maxContext = Object.hasOwn(windows, ref.model) ? windows[ref.model] : undefined;
    if (maxContext !== undefined) models[role] = { ...ref, maxContext };
  }
  return { ...config, models };
}

/**
 * Every window `source`'s own list gives, and models.dev's for the rest when one of `models` isn't among them. None when
 * neither answers.
 */
async function listedWindows(
  source: ModelSource,
  models: readonly string[],
  options: ModelWindowOptions,
): Promise<Record<string, number>> {
  const own = windowsOf(await ownList(source, options).catch(() => []));
  if (models.every((model) => Object.hasOwn(own, model))) return own;
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const catalog = await listCatalogModels(source, { fetch: options.fetch, signal }).catch(() => undefined);
  return { ...windowsOf(catalog ?? []), ...own };
}

/** The provider's own list for the user's key; none from a custom endpoint the user hasn't allowed yet. */
async function ownList(source: ModelSource, { env, fetch, trustFile }: ModelWindowOptions): Promise<ListedModel[]> {
  const endpoint = keyedEndpoint(source, env);
  // The user is asked about an endpoint when a model there is first used, not for a look at its list.
  if (endpoint && !(await new EndpointTrustStore(trustFile ?? defaultTrustFile(env)).isTrusted(endpoint))) return [];
  return accountModels(source, {
    env,
    fetch,
    trust: TRUST_ALL_ENDPOINTS,
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });
}

function windowsOf(models: readonly ListedModel[]): Record<string, number> {
  return Object.fromEntries(models.flatMap(({ id, contextWindow }) => (contextWindow ? [[id, contextWindow]] : [])));
}

function sourceKey({ provider, baseUrl }: ModelSource): string {
  return baseUrl === undefined ? provider : `${provider} ${baseUrl}`;
}

function windowsFile(env: Env): string {
  return join(userConfigDir(env), "model-windows.json");
}

async function readWindows(env: Env): Promise<WindowsFile> {
  try {
    const parsed = WindowsFileSchema.safeParse(JSON.parse(await readFile(windowsFile(env), "utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // Missing or damaged: it is only a cache, so start again.
  }
  return { version: 1, sources: {} };
}
