import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { assertNever, type ModelRef, type ProviderKind } from "@stepwise/schema";
import { createAiSdkProvider } from "./ai-sdk.js";
import { ProviderConfigError } from "./errors.js";
import type { ModelProvider } from "./types.js";

/** The variable each provider reads its API key from unless `apiKeyEnv` names another one. */
export const DEFAULT_API_KEY_ENV: Readonly<Record<ProviderKind, string | undefined>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  // Local servers such as Ollama need no key, so there is no default.
  "openai-compatible": undefined,
};

/** Context window assumed when `maxContext` isn't set. Unknown servers get a small, safe default. */
export const DEFAULT_MAX_CONTEXT: Readonly<Record<ProviderKind, number>> = {
  anthropic: 200_000,
  openai: 128_000,
  "openai-compatible": 8_192,
};

/** Environment and test seams for `createProvider`. */
export interface CreateProviderOptions {
  /** Where API keys are read from: pass `process.env` from the entry point. */
  env: Readonly<Record<string, string | undefined>>;
  /** Replaces the global `fetch`, for tests. */
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

/**
 * Builds the provider a `.harness/config.json` model entry describes.
 * @throws ProviderConfigError when the API key the provider needs isn't set.
 */
export function createProvider(ref: ModelRef, options: CreateProviderOptions): ModelProvider {
  const id = `${ref.provider}:${ref.model}`;
  const apiKey = resolveApiKey(ref, options.env);
  const maxContext = ref.maxContext ?? DEFAULT_MAX_CONTEXT[ref.provider];
  const common = { id, timeoutMs: options.timeoutMs, defaultMaxOutputTokens: ref.maxOutputTokens };
  switch (ref.provider) {
    case "anthropic": {
      const anthropic = createAnthropic({ apiKey, baseURL: ref.baseUrl, fetch: options.fetch });
      return createAiSdkProvider({
        ...common,
        model: anthropic(ref.model),
        capabilities: { maxContext, structuredOutput: "native" },
      });
    }
    case "openai": {
      // The official adapter, on Chat Completions: it knows OpenAI's reasoning models (max_completion_tokens,
      // developer role, no sampling settings), which the generic OpenAI-compatible adapter doesn't.
      const openai = createOpenAI({ apiKey, baseURL: ref.baseUrl, fetch: options.fetch });
      return createAiSdkProvider({
        ...common,
        model: openai.chat(ref.model),
        capabilities: { maxContext, structuredOutput: "native" },
        // Strict mode rejects schemas with optional fields; generateObject validates the reply anyway.
        providerOptions: { openai: { strictJsonSchema: false } },
      });
    }
    case "openai-compatible": {
      const compatible = createOpenAICompatible({
        name: "openai-compatible",
        baseURL: ref.baseUrl,
        apiKey,
        fetch: options.fetch,
      });
      return createAiSdkProvider({
        ...common,
        model: compatible.chatModel(ref.model),
        capabilities: { maxContext, structuredOutput: "json-mode" },
      });
    }
    default:
      return assertNever(ref);
  }
}

function resolveApiKey(ref: ModelRef, env: CreateProviderOptions["env"]): string | undefined {
  const variable = ref.apiKeyEnv ?? DEFAULT_API_KEY_ENV[ref.provider];
  if (variable === undefined) return undefined;
  const key = env[variable];
  if (key !== undefined && key.trim() !== "") return key.trim();
  const hint = ref.apiKeyEnv
    ? "set it, or change apiKeyEnv in .harness/config.json"
    : "set it, or name another variable with apiKeyEnv in .harness/config.json";
  throw new ProviderConfigError(`${ref.provider} needs an API key, but ${variable} is not set: ${hint}.`);
}
