import { createAlibaba } from "@ai-sdk/alibaba";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createMoonshotAI } from "@ai-sdk/moonshotai";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  assertNever,
  DEFAULT_API_KEY_ENV,
  type ModelRef,
  PROVIDER_ENDPOINTS,
  type ProviderKind,
} from "@larkcode/schema";
import { wrapLanguageModel } from "ai";
import { createAiSdkProvider } from "./ai-sdk.js";
import { CHATGPT_API_URL, chatGptFetch, chatGptPlanErrors, chatGptProblem, type GetChatGptToken } from "./chatgpt.js";
import { ProviderConfigError } from "./errors.js";
import {
  glmQuickOptions,
  isSelfPaced,
  kimiQuickOptions,
  maxThinkingOf,
  minimaxQuickOptions,
  serverQuickOptions,
  thinkingBudgetOf,
  thinkingLimitOf,
} from "./thinking.js";
import type { ModelProvider, TextRequest } from "./types.js";

// Defined with the schema so the UI can name key variables without importing the SDKs; re-exported for callers here.
export { DEFAULT_API_KEY_ENV };

/** Where a local Ollama server serves its OpenAI-style API. */
export const OLLAMA_DEFAULT_BASE_URL = "http://localhost:11434/v1";

/** Context window assumed when neither `maxContext` nor the model says (see `contextWindowOf`). Unknown servers get a small, safe default. */
export const DEFAULT_MAX_CONTEXT: Readonly<Record<ProviderKind, number>> = {
  anthropic: 200_000,
  openai: 128_000,
  // The smallest window Codex documents for the plan's recommended models.
  chatgpt: 272_000,
  google: 1_000_000,
  // DeepSeek V4 models have a 1M window; the others are the smallest window of their makers' current models, so
  // older or smaller ones still fit. Raise `maxContext` for a model with more.
  deepseek: 1_000_000,
  qwen: 128_000,
  "alibaba-token-plan": 128_000,
  kimi: 256_000,
  glm: 200_000,
  minimax: 200_000,
  // Ollama's own default context is small; raise `maxContext` (and the model's num_ctx) for bigger models.
  ollama: 8_192,
  "openai-compatible": 8_192,
};

/**
 * Model Studio's models with a 1M window, by its documentation, among many with less: the Token Plan and Qwen's own API
 * serve several makers' models, so one size for each provider would leave most of the window unused.
 */
const MODEL_STUDIO_1M =
  /^(qwen4-(max|35b-a3b)|qwen3\.8-(max|flash)|qwen3\.7-(max|plus|flash)|qwen3\.[56]-(plus|flash)|qwen3-coder-flash|qwen-(plus|flash)(?!-character)|deepseek-v4(\.\d+)?-(flash|pro)|glm-5\.[234]|kimi-k3)(?![\d.])/i;
const MODEL_STUDIO_PROVIDERS: ReadonlySet<ProviderKind> = new Set(["qwen", "alibaba-token-plan"]);

/** The context window LarkCode counts on for `ref`: the one set by hand, the model's own, or its provider's default. */
export function contextWindowOf({ provider, model, maxContext }: ModelRef): number {
  if (maxContext !== undefined) return maxContext;
  if (MODEL_STUDIO_PROVIDERS.has(provider) && MODEL_STUDIO_1M.test(model)) return 1_000_000;
  return DEFAULT_MAX_CONTEXT[provider];
}

/** The output limit for Qwen when `maxOutputTokens` isn't set. Model Studio counts only the reply in it. */
export const QWEN_DEFAULT_MAX_OUTPUT_TOKENS = 32_768;

/**
 * The room for a DeepSeek V4 reply on Model Studio, besides its thinking: a Low Level Design with some 30 chunks takes
 * about 40,000 tokens, and the models allow 393,216. Thinking that runs away is stopped by its own limit, so this one
 * only has to end a reply that repeats itself.
 */
export const DEEPSEEK_REPLY_TOKENS = 128_000;

/** The output limit for a Model Studio model: DeepSeek's counts its thinking too, Qwen's only the reply. */
function modelStudioOutputLimit(ref: ModelRef): number {
  if (!ref.model.startsWith("deepseek")) return QWEN_DEFAULT_MAX_OUTPUT_TOKENS;
  const reply = ref.model.startsWith("deepseek-v4") ? DEEPSEEK_REPLY_TOKENS : QWEN_DEFAULT_MAX_OUTPUT_TOKENS;
  return reply + maxThinkingOf(ref);
}

/** The DeepSeek models that Model Studio documents a `low` reasoning effort for; the others take `high` and `max`. */
const LOW_EFFORT_DEEPSEEK = /^deepseek-v4(\.1-flash|-flash-0731|-pro-0813)/;

/**
 * The `reasoning_effort` Model Studio takes for a DeepSeek model, which ignores the thinking budget its Qwen models
 * keep to. Undefined leaves the model's default, `high`.
 */
function deepSeekEffort({ model, effort }: ModelRef): string | undefined {
  if (!model.startsWith("deepseek-v4")) return undefined;
  if (effort === "low") return LOW_EFFORT_DEEPSEEK.test(model) ? effort : undefined;
  return effort === "high" || effort === "max" ? effort : undefined;
}

/** `fetch`, adding `reasoning_effort` to requests that let the model think: the Alibaba adapter has no setting for it. */
function withReasoningEffort(effort: string, fetch = globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    if (typeof init?.body !== "string") return fetch(input, init);
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (body.enable_thinking === false) return fetch(input, init);
    return fetch(input, { ...init, body: JSON.stringify({ ...body, reasoning_effort: effort }) });
  };
}

/** Whether `ref`'s model should think as long as it sees fit (see `ModelCapabilities.thinksFreely`). */
function thinksFreely(ref: ModelRef): boolean {
  return ref.effort === "high" || ref.effort === "max" || (ref.effort === undefined && isSelfPaced(ref));
}

/** Whether `ref`'s model runs on the user's own computer. */
function isLocal({ provider, baseUrl }: ModelRef): boolean {
  const url = baseUrl ?? (provider === "ollama" ? OLLAMA_DEFAULT_BASE_URL : undefined);
  return url !== undefined && LOCAL_HOSTS.has(new URL(url).hostname);
}

const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** OpenAI's models may reason silently for minutes, so a ChatGPT plan call may stay quiet longer than others. */
const CHATGPT_TIMEOUT_MS = 10 * 60_000;

/** DeepSeek's switch for answering without thinking first. */
const DEEPSEEK_NO_THINKING = { deepseek: { thinking: { type: "disabled" } } } as const;

/** Environment and test seams for `createProvider`. */
export interface CreateProviderOptions {
  /** Where API keys are read from: pass `process.env` from the entry point. */
  env: Readonly<Record<string, string | undefined>>;
  /** Gets the access token for `chatgpt` models. Unset: they can't be used. */
  chatGptToken?: GetChatGptToken;
  /** Replaces the global `fetch`, for tests. */
  fetch?: typeof globalThis.fetch;
  /** How long a call may go without sending anything; see `DEFAULT_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** The most one call may take in all; see `MAX_REQUEST_MS`. For tests. */
  maxRequestMs?: number;
}

/**
 * Builds the provider a `config.json` model entry describes.
 * @throws ProviderConfigError when the API key (or ChatGPT sign-in) the provider needs isn't set.
 */
export function createProvider(ref: ModelRef, options: CreateProviderOptions): ModelProvider {
  const provider = createForEffort(ref, options);
  const lighter = takesLowEffort(ref) ? createForEffort({ ...ref, effort: "low" }, options) : undefined;
  const mayStopDrafts = !isThinkingSetByUser(ref) && !isSelfPaced(ref);
  return {
    ...provider,
    generateText: (request) =>
      lighter && request.effort === "low"
        ? lighter.generateText({ ...request, maxOutputTokens: shortOutput(request, ref) })
        : provider.generateText({
            ...request,
            maxThinkingTokens: undefined,
            maxDraftLines: mayStopDrafts ? request.maxDraftLines : undefined,
          }),
  };
}

/** Room for the answer to a request that limits the thinking before it: several times what such answers take. */
const SHORT_ANSWER_TOKENS = 10_000;

/** The output limit of a request that limits its thinking: a model that writes on and on is stopped within a minute. */
function shortOutput({ maxOutputTokens, maxThinkingTokens }: TextRequest, ref: ModelRef): number | undefined {
  if (maxOutputTokens !== undefined || maxThinkingTokens === undefined) return maxOutputTokens;
  return Math.min(maxThinkingTokens + SHORT_ANSWER_TOKENS, ref.maxOutputTokens ?? Number.POSITIVE_INFINITY);
}

/** Whether a request may ask `ref`'s model to think less (see `TextRequest.effort`). */
function takesLowEffort(ref: ModelRef): boolean {
  const mayRefuse = ref.provider === "ollama" || ref.provider === "openai-compatible";
  return !isThinkingSetByUser(ref) && !mayRefuse && !isSelfPaced(ref);
}

function isThinkingSetByUser(ref: ModelRef): boolean {
  return (
    ref.effort !== undefined ||
    ("thinking" in ref && ref.thinking !== undefined) ||
    ("thinkingBudget" in ref && ref.thinkingBudget !== undefined)
  );
}

function createForEffort(ref: ModelRef, options: CreateProviderOptions): ModelProvider {
  const id = `${ref.provider}:${ref.model}`;
  const apiKey = resolveApiKey(ref, options.env);
  const maxContext = contextWindowOf(ref);
  const common = {
    id,
    timeoutMs: options.timeoutMs,
    maxRequestMs: options.maxRequestMs,
    defaultMaxOutputTokens: ref.maxOutputTokens,
    effort: ref.effort,
    thinkingLimit: thinkingLimitOf(ref, maxContext),
    isAlwaysQuick: "thinking" in ref && ref.thinking === false,
  };
  // Every API LarkCode speaks can carry tools, and the SDK writes each one's format. Whether the model behind it can
  // use them shows when it is asked: callers go on without tools when it can't.
  const base = { maxContext, toolCalls: true, thinksFreely: thinksFreely(ref), isLocal: isLocal(ref) };
  switch (ref.provider) {
    case "anthropic": {
      const anthropic = createAnthropic({ apiKey, baseURL: ref.baseUrl, fetch: options.fetch });
      return createAiSdkProvider({
        ...common,
        model: anthropic(ref.model),
        capabilities: { ...base, structuredOutput: "native" },
        // Anthropic caches a prompt only up to a marked breakpoint; reads then cost a tenth of the input price.
        cacheMarker: { anthropic: { cacheControl: { type: "ephemeral" } } },
      });
    }
    case "openai": {
      // The official adapter, on Chat Completions: it knows OpenAI's reasoning models (max_completion_tokens,
      // developer role, no sampling settings), which the generic OpenAI-compatible adapter doesn't.
      const openai = createOpenAI({ apiKey, baseURL: ref.baseUrl, fetch: options.fetch });
      return createAiSdkProvider({
        ...common,
        model: openai.chat(ref.model),
        capabilities: { ...base, structuredOutput: "native" },
        // Strict mode rejects schemas with optional fields; generateObject validates the reply anyway.
        providerOptions: { openai: { strictJsonSchema: false } },
        // Other servers behind a custom address may not know the field.
        usesCacheKey: ref.baseUrl === undefined,
      });
    }
    case "chatgpt": {
      if (!options.chatGptToken)
        throw new ProviderConfigError("chatgpt needs a ChatGPT sign-in, which isn't available here.");
      // The plan is only served on the Responses API. chatGptFetch puts the real token on each request.
      const openai = createOpenAI({
        apiKey: "chatgpt-plan",
        baseURL: CHATGPT_API_URL,
        fetch: chatGptFetch(options.chatGptToken, options.fetch),
      });
      return createAiSdkProvider({
        ...common,
        timeoutMs: options.timeoutMs ?? CHATGPT_TIMEOUT_MS,
        model: wrapLanguageModel({ model: openai.responses(ref.model), middleware: chatGptPlanErrors }),
        capabilities: { ...base, structuredOutput: "native" },
        providerOptions: {
          openai: {
            store: false,
            strictJsonSchema: false,
            // The plan refuses system messages, and its models all reason, including ones newer than the SDK.
            systemMessageMode: "developer",
            forceReasoning: true,
            reasoningSummary: "auto",
          },
        },
        usesCacheKey: true,
        explainError: chatGptProblem,
        requiresCompletion: true,
      });
    }
    case "google": {
      const google = createGoogleGenerativeAI({ apiKey, baseURL: ref.baseUrl, fetch: options.fetch });
      return createAiSdkProvider({
        ...common,
        model: google(ref.model),
        // JSON mode rather than a response schema: Gemini accepts only a subset of JSON Schema and rejects some of
        // what zod emits. The schema still goes in the prompt and generateObject validates the reply.
        capabilities: { ...base, structuredOutput: "json-mode" },
      });
    }
    case "deepseek": {
      // The official adapter: DeepSeek's thinking models need their reasoning sent back on every assistant turn,
      // which the generic adapter doesn't do (and generateObject's retries send the rejected reply back).
      const deepseek = createDeepSeek({ apiKey, baseURL: ref.baseUrl, fetch: options.fetch });
      return createAiSdkProvider({
        ...common,
        model: deepseek(ref.model),
        capabilities: { ...base, structuredOutput: "json-mode" },
        quickOptions: [DEEPSEEK_NO_THINKING],
      });
    }
    case "qwen":
    case "alibaba-token-plan": {
      // The Token Plan serves the same Model Studio API from its own endpoint.
      const effort = deepSeekEffort(ref);
      const alibaba = createAlibaba({
        apiKey,
        baseURL: ref.baseUrl ?? PROVIDER_ENDPOINTS[ref.provider]?.global,
        fetch: effort === undefined ? options.fetch : withReasoningEffort(effort, options.fetch),
      });
      return createAiSdkProvider({
        ...common,
        defaultMaxOutputTokens: ref.maxOutputTokens ?? modelStudioOutputLimit(ref),
        model: alibaba.chatModel(ref.model),
        capabilities: { ...base, structuredOutput: "json-mode" },
        providerOptions: { alibaba: { thinkingBudget: thinkingBudgetOf(ref) } },
        quickOptions: [{ alibaba: { enableThinking: false } }],
      });
    }
    case "kimi": {
      const moonshot = createMoonshotAI({
        apiKey,
        baseURL: ref.baseUrl ?? PROVIDER_ENDPOINTS.kimi?.global,
        fetch: options.fetch,
      });
      return createAiSdkProvider({
        ...common,
        model: moonshot(ref.model),
        capabilities: { ...base, structuredOutput: "json-mode" },
        quickOptions: kimiQuickOptions(ref),
      });
    }
    case "glm":
    case "minimax": {
      // No official AI SDK adapter; both serve an OpenAI-style Chat Completions API. GLM documents JSON mode;
      // MiniMax doesn't, so its replies are asked for JSON in the prompt only.
      const compatible = createOpenAICompatible({
        name: ref.provider,
        baseURL: ref.baseUrl ?? PROVIDER_ENDPOINTS[ref.provider]?.global ?? "",
        apiKey,
        fetch: options.fetch,
      });
      return createAiSdkProvider({
        ...common,
        model: compatible.chatModel(ref.model),
        capabilities: { ...base, structuredOutput: ref.provider === "glm" ? "json-mode" : "prompt" },
        quickOptions: ref.provider === "glm" ? glmQuickOptions(ref) : minimaxQuickOptions(ref),
      });
    }
    case "ollama":
    case "openai-compatible": {
      // Ollama has no official AI SDK adapter; its OpenAI-style endpoint works with the generic one in JSON mode.
      const compatible = createOpenAICompatible({
        name: ref.provider,
        baseURL: ref.baseUrl ?? OLLAMA_DEFAULT_BASE_URL,
        apiKey,
        fetch: options.fetch,
      });
      return createAiSdkProvider({
        ...common,
        model: compatible.chatModel(ref.model),
        capabilities: { ...base, structuredOutput: "json-mode" },
        quickOptions: serverQuickOptions(ref),
      });
    }
    default:
      return assertNever(ref);
  }
}

/**
 * The API key `ref` uses, or undefined for a provider that needs none.
 * @throws ProviderConfigError when it needs one that isn't set.
 */
export function resolveApiKey(
  ref: Pick<ModelRef, "provider" | "apiKeyEnv">,
  env: CreateProviderOptions["env"],
): string | undefined {
  const variable = ref.apiKeyEnv ?? DEFAULT_API_KEY_ENV[ref.provider];
  if (variable === undefined) return undefined;
  const key = env[variable];
  if (key !== undefined && key.trim() !== "") return key.trim();
  const other = ref.apiKeyEnv ? "change apiKeyEnv" : "name another variable with apiKeyEnv";
  throw new ProviderConfigError(
    `${ref.provider} needs an API key, but ${variable} is not set. Save it with "larkcode keys set ${variable}" ` +
      `(or under API keys… in the desktop app), set it in the environment, or ${other} in the project's config.json.`,
  );
}
