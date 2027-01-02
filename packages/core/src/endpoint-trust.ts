import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { t } from "@larkcode/i18n";
import { DEFAULT_API_KEY_ENV, type ModelProvider, type ModelSource } from "@larkcode/providers";
import { type Config, EnvVarNameSchema, isProviderEndpoint, type ModelRef, type Role } from "@larkcode/schema";
import { z } from "zod";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { atomicWrite } from "./store.js";
import { userConfigDir } from "./user-config.js";

/**
 * A server other than the provider's own that a model entry sends an API key to: its `baseUrl` and the variable the
 * key comes from. A cloned project can still carry LarkCode files from an older version, which kept them in the project
 * (see `openProjectState`), and those could point `baseUrl` anywhere, so the user must allow each one before their key
 * goes there.
 */
export interface KeyedEndpoint {
  baseUrl: string;
  apiKeyEnv: string;
}

/**
 * The endpoint `ref` would send a key to, or undefined when it sends none to a custom server: no `baseUrl` (the
 * provider's own API), a `baseUrl` that is one of the provider's own regional endpoints (such as Kimi's China API),
 * no key variable (a local server such as Ollama), or the variable is empty.
 */
export function keyedEndpoint(
  ref: ModelRef | ModelSource,
  env: Readonly<Record<string, string | undefined>>,
): KeyedEndpoint | undefined {
  if (ref.baseUrl === undefined || isProviderEndpoint(ref.provider, ref.baseUrl)) return undefined;
  const apiKeyEnv = ref.apiKeyEnv ?? DEFAULT_API_KEY_ENV[ref.provider];
  if (apiKeyEnv === undefined || (env[apiKeyEnv] ?? "").trim() === "") return undefined;
  return { baseUrl: normaliseBaseUrl(ref.baseUrl), apiKeyEnv };
}

/** Every endpoint the config's models send a key to, once each, with the roles that use it. */
export function keyedEndpoints(
  config: Config,
  env: Readonly<Record<string, string | undefined>>,
): Array<KeyedEndpoint & { roles: Role[] }> {
  const byKey = new Map<string, KeyedEndpoint & { roles: Role[] }>();
  for (const [role, ref] of Object.entries(config.models) as [Role, ModelRef | undefined][]) {
    const endpoint = ref && keyedEndpoint(ref, env);
    if (!endpoint) continue;
    const existing = byKey.get(endpointKey(endpoint));
    if (existing) existing.roles.push(role);
    else byKey.set(endpointKey(endpoint), { ...endpoint, roles: [role] });
  }
  return [...byKey.values()];
}

/** Where the endpoints the user allowed are kept: outside every project, so a project can't allow its own. */
export function defaultTrustFile(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  return join(userConfigDir(env, platform, home), "trusted-endpoints.json");
}

const TrustFileSchema = z.strictObject({
  version: z.literal(1),
  endpoints: z.array(z.strictObject({ baseUrl: z.string().min(1), apiKeyEnv: EnvVarNameSchema })),
});

/** The endpoints the user has allowed, in a JSON file of their own (see `defaultTrustFile`). */
export class EndpointTrustStore {
  constructor(readonly path: string) {}

  async isTrusted(endpoint: KeyedEndpoint): Promise<boolean> {
    const key = endpointKey(endpoint);
    return (await this.read()).some((e) => endpointKey(e) === key);
  }

  /** Remembers `endpoints` as allowed. */
  async trust(endpoints: readonly KeyedEndpoint[]): Promise<void> {
    const current = await this.read();
    const known = new Set(current.map(endpointKey));
    const added = endpoints.filter((e) => !known.has(endpointKey(e)));
    if (added.length === 0) return;
    const file = {
      version: 1,
      endpoints: [...current, ...added.map(({ baseUrl, apiKeyEnv }) => ({ baseUrl, apiKeyEnv }))],
    };
    await atomicWrite(this.path, `${JSON.stringify(file, null, 2)}\n`);
  }

  private async read(): Promise<KeyedEndpoint[]> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return [];
      throw err;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    const parsed = TrustFileSchema.safeParse(json);
    if (!parsed.success) {
      throw new LarkCodeError(t`${this.path} is invalid. Fix it, or delete it and allow your endpoints again.`);
    }
    return parsed.data.endpoints.map((e) => ({ ...e, baseUrl: normaliseBaseUrl(e.baseUrl) }));
  }
}

/** Decides whether a model may send its API key to a custom endpoint. */
export interface EndpointTrust {
  /**
   * Resolves once `endpoint` may receive its key.
   * @throws LarkCodeError when the user hasn't allowed it and can't be asked, or says no.
   */
  check(endpoint: KeyedEndpoint): Promise<void>;
}

/** Allows every endpoint: for ones the user typed themselves (`check-models --base-url`), and for tests. */
export const TRUST_ALL_ENDPOINTS: EndpointTrust = { check: async () => {} };

/**
 * Endpoint trust backed by `store`. An endpoint not yet allowed is put to `confirm`, which asks the user; a yes is
 * remembered. Without `confirm` (no terminal, an agent running the CLI) an unknown endpoint is refused, with how to
 * allow it. Concurrent checks of one endpoint share a single question.
 */
export function endpointTrust(
  store: EndpointTrustStore,
  confirm?: (endpoint: KeyedEndpoint) => Promise<boolean>,
): EndpointTrust {
  const checks = new Map<string, Promise<void>>();
  // One question at a time, even when several models start at once.
  let asking: Promise<unknown> = Promise.resolve();
  const ask = (endpoint: KeyedEndpoint, confirm: (endpoint: KeyedEndpoint) => Promise<boolean>): Promise<boolean> => {
    const answer = asking.then(() => confirm(endpoint));
    asking = answer.catch(() => {});
    return answer;
  };
  const decide = async (endpoint: KeyedEndpoint): Promise<void> => {
    if (await store.isTrusted(endpoint)) return;
    const what = t`your ${endpoint.apiKeyEnv} API key to ${endpoint.baseUrl}`;
    if (!confirm) {
      throw new LarkCodeError(
        t`This project's LarkCode settings would send ${what}, a server you haven't allowed. If you set that endpoint up yourself, run "larkcode trust" in a terminal to allow it; otherwise remove baseUrl from its config.json.`,
      );
    }
    if (!(await ask(endpoint, confirm))) {
      throw new LarkCodeError(
        t`Didn't send ${what}. Fix or remove baseUrl in the project's config.json, or allow the endpoint if you trust it.`,
      );
    }
    await store.trust([endpoint]);
  };
  return {
    check(endpoint) {
      const key = endpointKey(endpoint);
      let pending = checks.get(key);
      if (!pending) {
        pending = decide(endpoint);
        // A refusal isn't remembered, so the next action asks again.
        pending.catch(() => checks.delete(key));
        checks.set(key, pending);
      }
      return pending;
    },
  };
}

/** The question to ask before allowing `endpoint`. */
export function trustQuestion(endpoint: KeyedEndpoint): string {
  return t`This project's LarkCode settings send your ${endpoint.apiKeyEnv} API key to ${endpoint.baseUrl}, which isn't the provider's own server. Allow it only if you set that endpoint up yourself.`;
}

/** `provider`, made to pass `trust` for `endpoint` before every request. */
export function gateProvider(provider: ModelProvider, endpoint: KeyedEndpoint, trust: EndpointTrust): ModelProvider {
  return {
    ...provider,
    generateText: async (request) => {
      await trust.check(endpoint);
      return provider.generateText(request);
    },
  };
}

function normaliseBaseUrl(baseUrl: string): string {
  try {
    return new URL(baseUrl).href.replace(/\/+$/, "");
  } catch {
    return baseUrl;
  }
}

function endpointKey(endpoint: KeyedEndpoint): string {
  return `${endpoint.apiKeyEnv} ${endpoint.baseUrl}`;
}
