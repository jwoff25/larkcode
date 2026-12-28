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
  type ThinkingEffort,
} from "@larkcode/schema";
import { wrapLanguageModel } from "ai";
import { createAiSdkProvider } from "./ai-sdk.js";
import { CHATGPT_API_URL, chatGptFetch, chatGptPlanErrors, chatGptProblem, type GetChatGptToken } from "./chatgpt.js";
import { ProviderConfigError } from "./errors.js";
import type { ModelProvider } from "./types.js";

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

/**
 * Limits for Qwen's thinking models on Model Studio, which otherwise reason without bound: a long or looping
 * chain of thought can stream for half an hour before a chunk's JSON arrives. The thinking budget caps the
 * reasoning (a role's `thinkingBudget` overrides it); the output limit (Model Studio counts only the reply in it)
 * applies when `maxOutputTokens` isn't set. 16k tokens of thinking took minutes per call and mostly went on
 * second-guessing ("wait, actually..."), so the default is 8k.
 */
export const QWEN_THINKING_BUDGET = 8_192;
export const QWEN_DEFAULT_MAX_OUTPUT_TOKENS = 32_768;

/** What each thinking effort allows Qwen: it takes a number of tokens rather than a level. */
const QWEN_EFFORT_BUDGETS: Readonly<Record<ThinkingEffort, number>> = {
  low: 2_048,
  medium: QWEN_THINKING_BUDGET,
  high: 16_384,
  max: 32_768,
};

/**
 * How far past its thinking budget a model gets before LarkCode stops it. Token counts of a stream are estimates, so
 * an API that keeps to the budget itself must never be cut short by this.
 */
const THINKING_MARGIN = 1.25;

/** How many tokens a role's model may think, by its own budget or its effort. */
function thinkingBudgetOf(ref: ModelRef): number {
  const budget = "thinkingBudget" in ref ? ref.thinkingBudget : undefined;
  return budget ?? QWEN_EFFORT_BUDGETS[ref.effort ?? "medium"];
}

/**
 * How much more a model may think for each token of its prompt. Stopping it costs the whole prompt again at full
 * price, and a thinking token costs about four of those, so the longer the prompt, the later it pays to stop. On real
 * chunks most steps that were stopped at the budget would have ended by themselves soon after.
 */
const THINKING_PER_PROMPT_TOKEN = 1 / 8;

/** However long the prompt, a model stops at this many times its budget: past it, it is going round in circles. */
const MAX_THINKING_MULTIPLE = 3;

/** The most `ref`'s model may think, whatever its prompt. A budget set by hand is kept to. */
function maxThinkingOf(ref: ModelRef): number {
  const isSetByHand = "thinkingBudget" in ref && ref.thinkingBudget !== undefined;
  return Math.ceil(thinkingBudgetOf(ref) * (isSetByHand ? THINKING_MARGIN : MAX_THINKING_MULTIPLE));
}

/** When LarkCode stops `ref`'s model thinking (see `AiSdkProviderOptions.thinkingLimit`). */
function thinkingLimitOf(ref: ModelRef): (promptTokens: number) => number {
  const base = thinkingBudgetOf(ref) * THINKING_MARGIN;
  const most = maxThinkingOf(ref);
  return (promptTokens) => Math.min(most, Math.ceil(base + promptTokens * THINKING_PER_PROMPT_TOKEN));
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

/** Whose models pace their own thinking well: telling them to be quick only makes their answers worse. */
const SELF_PACED_PROVIDERS: ReadonlySet<ProviderKind> = new Set(["anthropic", "openai", "chatgpt", "google"]);

/** Whether `ref`'s model should think as long as it sees fit (see `ModelCapabilities.thinksFreely`). */
function thinksFreely({ provider, effort }: ModelRef): boolean {
  return effort === "high" || effort === "max" || (effort === undefined && SELF_PACED_PROVIDERS.has(provider));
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
  const id = `${ref.provider}:${ref.model}`;
  const apiKey = resolveApiKey(ref, options.env);
  const maxContext = contextWindowOf(ref);
  const common = {
    id,
    timeoutMs: options.timeoutMs,
    maxRequestMs: options.maxRequestMs,
    defaultMaxOutputTokens: ref.maxOutputTokens,
    effort: ref.effort,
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
        ...(ref.thinking === false ? { providerOptions: DEEPSEEK_NO_THINKING } : {}),
        noThinkingOptions: DEEPSEEK_NO_THINKING,
        thinkingLimit: thinkingLimitOf(ref),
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
        // DeepSeek's output limit counts its thinking too, so the reply gets the same room as on Qwen.
        defaultMaxOutputTokens:
          ref.maxOutputTokens ??
          QWEN_DEFAULT_MAX_OUTPUT_TOKENS + (ref.model.startsWith("deepseek") ? maxThinkingOf(ref) : 0),
        model: alibaba.chatModel(ref.model),
        capabilities: { ...base, structuredOutput: "json-mode" },
        providerOptions: {
          alibaba: ref.thinking === false ? { enableThinking: false } : { thinkingBudget: thinkingBudgetOf(ref) },
        },
        noThinkingOptions: { alibaba: { enableThinking: false } },
        thinkingLimit: thinkingLimitOf(ref),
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
