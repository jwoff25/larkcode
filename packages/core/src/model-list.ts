import {
  type ListedModel,
  listCatalogModels,
  listProviderModels,
  type ModelSource,
  ProviderConfigError,
  ProviderRequestError,
} from "@larkcode/providers";
import { ChatGptAccount, defaultChatGptFile } from "./chatgpt-account.js";
import { keyedEndpoint } from "./endpoint-trust.js";
import { LarkCodeError } from "./errors.js";
import type { RoleProviderOptions } from "./roles.js";

/** The models to choose from for one provider, and where the list came from. */
export interface ModelList {
  models: ListedModel[];
  /** `account`: the provider's own list for the user's key or sign-in. `catalog`: the public models.dev database. */
  from: "account" | "catalog";
  /** Why the provider's own list couldn't be read, if it couldn't. */
  problem?: string;
}

/** Where keys come from and who allows custom endpoints, as for running the models. */
export type ModelListOptions = Pick<RoleProviderOptions, "env" | "fetch" | "trust"> & { signal?: AbortSignal };

/**
 * The models `source` offers: the provider's own list for the user's key, or models.dev's when that can't be read (no
 * key yet, a provider without a list). A key goes to a custom endpoint only once `options.trust` allows it. With
 * neither list the result has no models and says why, since a model's name can always be typed.
 */
export async function listModels(source: ModelSource, options: ModelListOptions): Promise<ModelList> {
  let problem: string;
  try {
    return { models: await accountModels(source, options), from: "account" };
  } catch (err) {
    options.signal?.throwIfAborted();
    problem = expectedProblem(err);
  }
  try {
    const models = await listCatalogModels(source, options);
    return models ? { models, from: "catalog", problem } : { models: [], from: "account", problem };
  } catch (err) {
    options.signal?.throwIfAborted();
    return { models: [], from: "catalog", problem: `${problem} ${expectedProblem(err)}` };
  }
}

/** The provider's own list for the user's key or sign-in; throws when it can't be read. */
export async function accountModels(source: ModelSource, options: ModelListOptions): Promise<ListedModel[]> {
  if (source.provider === "chatgpt") {
    return new ChatGptAccount(defaultChatGptFile(options.env), { fetch: options.fetch }).models();
  }
  const endpoint = keyedEndpoint(source, options.env);
  if (endpoint) await options.trust.check(endpoint);
  return listProviderModels(source, options);
}

/** The message of a failure the user can act on; anything else is a bug and is thrown again. */
function expectedProblem(err: unknown): string {
  const isExpected =
    err instanceof LarkCodeError || err instanceof ProviderConfigError || err instanceof ProviderRequestError;
  if (!isExpected) throw err;
  return /[.!?]$/.test(err.message) ? err.message : `${err.message}.`;
}
