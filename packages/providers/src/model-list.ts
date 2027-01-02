import { t } from "@larkcode/i18n";
import { assertNever, type ModelRef, PROVIDER_ENDPOINTS, type ProviderKind } from "@larkcode/schema";
import { z } from "zod";
import { ProviderRequestError } from "./errors.js";
import { OLLAMA_DEFAULT_BASE_URL, resolveApiKey } from "./factory.js";

/** Whose models to list: a model entry without the model. */
export type ModelSource = Pick<ModelRef, "provider" | "baseUrl" | "apiKeyEnv">;

/** A model a provider offers. */
export interface ListedModel {
  /** What `config.json` calls it. */
  id: string;
  name: string;
  /** The most tokens it reads, when the list says. */
  contextWindow?: number;
}

/** Where keys come from, and test seams. */
export interface ListModelsOptions {
  env: Readonly<Record<string, string | undefined>>;
  /** Replaces the global `fetch`, for tests. */
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
}

/** The public model database that stands in for a provider whose own list can't be read. */
export const MODEL_CATALOG_URL = "https://models.dev/api.json";

const LIST_TIMEOUT_MS = 15_000;

/** Anthropic's and Google's largest page, which holds every model they have. */
const PAGE_SIZE = 1000;

/**
 * Models that don't write text, which no role can run on. Most providers' lists don't say what a model is for, so this
 * goes by name; one hidden by mistake can still be typed.
 */
const NOT_TEXT =
  /(^|[-_/.:])(embed|whisper|tts|asr|dall-e|image|audio|realtime|moderation|transcribe|sora|veo|lyria|wan\d|ocr|rerank|livetranslate|speech|cosyvoice|aqa|davinci|babbage|turbo-instruct)/i;

const tokenCount = z.number().int().positive().nullish().catch(undefined);

/** The list most providers share: OpenAI's, with the extra fields Anthropic, Kimi, OpenRouter and vLLM add. */
const ModelsReplySchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      display_name: z.string().min(1).nullish(),
      created: z.number().nullish(),
      max_input_tokens: tokenCount,
      context_length: tokenCount,
      max_model_len: tokenCount,
    }),
  ),
});

const GoogleReplySchema = z.object({
  models: z.array(
    z.object({
      name: z.string().min(1),
      displayName: z.string().min(1).optional(),
      inputTokenLimit: tokenCount,
      supportedGenerationMethods: z.array(z.string()).default([]),
    }),
  ),
});

const CatalogProviderSchema = z.object({
  models: z.record(
    z.string(),
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      release_date: z.string().default(""),
      status: z.string().optional(),
      modalities: z.object({ output: z.array(z.string()) }).optional(),
      limit: z.object({ context: tokenCount }).optional(),
    }),
  ),
});

/**
 * The models `source`'s own API lists for the user's key, newest first where the list has dates. ChatGPT plans have
 * their own list (`ChatGptAccount.models` in core).
 * @throws ProviderConfigError when the API key isn't set.
 * @throws ProviderRequestError when the list can't be read.
 */
export async function listProviderModels(source: ModelSource, options: ListModelsOptions): Promise<ListedModel[]> {
  const { provider } = source;
  const apiKey = resolveApiKey(source, options.env);
  const url = `${(source.baseUrl ?? defaultBaseUrl(provider)).replace(/\/+$/, "")}/models`;
  const headers = keyHeaders(provider, apiKey);
  if (provider === "google") {
    const reply = await getJson(provider, `${url}?pageSize=${PAGE_SIZE}`, headers, options);
    return parseReply(provider, GoogleReplySchema, reply)
      .models.filter((model) => model.supportedGenerationMethods.includes("generateContent"))
      .map((model) => {
        const id = model.name.replace(/^models\//, "");
        return listed(id, model.displayName, model.inputTokenLimit);
      })
      .filter(writesText);
  }
  const pageUrl = provider === "anthropic" ? `${url}?limit=${PAGE_SIZE}` : url;
  const reply = await getJson(provider, pageUrl, headers, options);
  return parseReply(provider, ModelsReplySchema, reply)
    .data.toSorted((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .map((model) =>
      listed(model.id, model.display_name, model.max_input_tokens ?? model.context_length ?? model.max_model_len),
    )
    .filter(writesText);
}

/**
 * `source`'s models in the public models.dev database, newest first, or undefined for a provider it can't stand in
 * for (a local or custom server, a ChatGPT plan). Nothing about the user is sent.
 * @throws ProviderRequestError when the database can't be read.
 */
export async function listCatalogModels(
  source: ModelSource,
  options: Omit<ListModelsOptions, "env">,
): Promise<ListedModel[] | undefined> {
  const catalogId = catalogProvider(source);
  if (catalogId === undefined) return undefined;
  const catalog = parseReply(
    "models.dev",
    z.record(z.string(), z.unknown()),
    await getJson("models.dev", MODEL_CATALOG_URL, {}, options),
  );
  const { models } = parseReply("models.dev", CatalogProviderSchema, catalog[catalogId]);
  return Object.values(models)
    .filter((model) => model.status !== "deprecated" && (model.modalities?.output.includes("text") ?? true))
    .toSorted((a, b) => b.release_date.localeCompare(a.release_date))
    .map((model) => listed(model.id, model.name, model.limit?.context))
    .filter(writesText);
}

function keyHeaders(provider: ProviderKind, apiKey: string | undefined): Record<string, string> {
  if (apiKey === undefined) return {};
  if (provider === "google") return { "x-goog-api-key": apiKey };
  if (provider === "anthropic") return { "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
  return { authorization: `Bearer ${apiKey}` };
}

function listed(id: string, name: string | null | undefined, contextWindow: number | null | undefined): ListedModel {
  return { id, name: name ?? id, ...(contextWindow ? { contextWindow } : {}) };
}

function writesText(model: ListedModel): boolean {
  return !NOT_TEXT.test(model.id);
}

/** Where `provider`'s API is when the model entry has no `baseUrl`; the first four are their SDKs' defaults. */
function defaultBaseUrl(provider: ProviderKind): string {
  switch (provider) {
    case "anthropic":
      return "https://api.anthropic.com/v1";
    case "openai":
      return "https://api.openai.com/v1";
    case "google":
      return "https://generativelanguage.googleapis.com/v1beta";
    case "deepseek":
      return "https://api.deepseek.com";
    case "ollama":
      return OLLAMA_DEFAULT_BASE_URL;
    case "qwen":
    case "alibaba-token-plan":
    case "kimi":
    case "glm":
    case "minimax": {
      const endpoint = PROVIDER_ENDPOINTS[provider]?.global;
      if (endpoint !== undefined) return endpoint;
      break;
    }
    case "openai-compatible":
      throw new ProviderRequestError(provider, t`enter the server's base URL to list its models`);
    case "chatgpt":
      break;
    default:
      return assertNever(provider);
  }
  throw new Error(`${provider} has no model list endpoint`);
}

/** The id models.dev lists `source` under. Its mainland-China services have entries of their own. */
function catalogProvider({ provider, baseUrl }: ModelSource): string | undefined {
  const china = PROVIDER_ENDPOINTS[provider]?.china;
  const isChina = china !== undefined && baseUrl?.replace(/\/+$/, "").toLowerCase() === china;
  switch (provider) {
    case "anthropic":
    case "openai":
    case "google":
    case "deepseek":
    case "alibaba-token-plan":
      return provider;
    case "qwen":
      return isChina ? "alibaba-cn" : "alibaba";
    case "kimi":
      return isChina ? "moonshotai-cn" : "moonshotai";
    case "glm":
      return isChina ? "zhipuai" : "zai";
    case "minimax":
      return isChina ? "minimax-cn" : "minimax";
    case "chatgpt":
    case "ollama":
    case "openai-compatible":
      return undefined;
    default:
      return assertNever(provider);
  }
}

async function getJson(
  from: string,
  url: string,
  headers: Record<string, string>,
  options: Omit<ListModelsOptions, "env">,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(LIST_TIMEOUT_MS);
  try {
    const response = await (options.fetch ?? fetch)(url, {
      headers,
      // `fetch` drops only the Authorization header when a redirect leaves the server, not the other key headers.
      redirect: "error",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (response.ok) return await response.json();
    // The reply's own text stays out of the message: some providers quote part of the key in it.
    const isRefused = response.status === 401 || response.status === 403;
    throw new ProviderRequestError(
      from,
      isRefused ? t`didn't accept the API key (HTTP ${response.status})` : t`HTTP ${response.status}`,
    );
  } catch (err) {
    if (err instanceof ProviderRequestError) throw err;
    options.signal?.throwIfAborted();
    const why = timeout.aborted ? t`no answer after ${LIST_TIMEOUT_MS / 1000}s` : t`couldn't be reached`;
    throw new ProviderRequestError(from, why, { cause: err });
  }
}

function parseReply<T>(from: string, schema: z.ZodType<T>, reply: unknown): T {
  const parsed = schema.safeParse(reply);
  if (parsed.success) return parsed.data;
  throw new ProviderRequestError(from, t`the list of models wasn't in the expected form`, { cause: parsed.error });
}
