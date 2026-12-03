import { assertNever } from "@larkcode/schema";
import { asSchema, generateText, type LanguageModel, type OutputInterface, type Warning } from "ai";
import { errorMessage, ProviderRequestError } from "./errors.js";
import type { JsonResponseFormat, ModelCapabilities, ModelProvider, TextRequest, TextResponse } from "./types.js";

/** How long one model call may take, including the SDK's own retries, before it is aborted. */
export const DEFAULT_TIMEOUT_MS = 180_000;

/** Retries the AI SDK makes, with backoff, for transient API errors such as 429, 5xx and dropped connections. */
const TRANSIENT_RETRIES = 2;

type ProviderOptions = Parameters<typeof generateText>[0]["providerOptions"];

/** What `createAiSdkProvider` needs to wrap an AI SDK model. */
export interface AiSdkProviderOptions {
  id: string;
  model: LanguageModel;
  capabilities: ModelCapabilities;
  /** Passed through to the AI SDK as `providerOptions`. */
  providerOptions?: ProviderOptions;
  timeoutMs?: number;
  /** Output limit for requests that don't set `maxOutputTokens`. Unset leaves the SDK's per-model default. */
  defaultMaxOutputTokens?: number;
}

/**
 * Wraps a Vercel AI SDK language model as a `ModelProvider`. The SDK stays behind this one file, so it can be
 * swapped out without touching core.
 */
export function createAiSdkProvider(options: AiSdkProviderOptions): ModelProvider {
  const { id, model, capabilities, providerOptions } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function generate(request: TextRequest): Promise<TextResponse> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    const warnings: string[] = [];
    try {
      const result = await generateText({
        model,
        system: request.system,
        messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
        maxOutputTokens: request.maxOutputTokens ?? options.defaultMaxOutputTokens,
        maxRetries: TRANSIENT_RETRIES,
        abortSignal: signal,
        providerOptions,
        // Collected and returned rather than printed, so clients decide whether to show them.
        onWarning: (event) => warnings.push(...event.warnings.map(formatWarning)),
        ...(request.json ? { output: rawJsonOutput(request.json, capabilities) } : {}),
      });
      return {
        text: result.text,
        usage: { inputTokens: result.totalUsage.inputTokens, outputTokens: result.totalUsage.outputTokens },
        finishReason: result.finishReason,
        warnings,
      };
    } catch (err) {
      if (timeout.aborted) {
        throw new ProviderRequestError(id, `request timed out after ${timeoutMs / 1000}s`, { cause: err });
      }
      if (request.signal?.aborted) throw new ProviderRequestError(id, "request was aborted", { cause: err });
      throw new ProviderRequestError(id, `request failed: ${errorMessage(err)}`, { cause: err });
    }
  }

  return { id, capabilities, generateText: generate };
}

/**
 * Asks the API for JSON but hands back the raw text. The SDK's own object output validates and throws on a bad
 * reply; `generateObject` instead feeds the problem back to the model and retries.
 */
function rawJsonOutput(format: JsonResponseFormat, capabilities: ModelCapabilities): OutputInterface<string, string> {
  const responseFormat = jsonResponseFormat(format, capabilities);
  return {
    name: "raw-json",
    responseFormat,
    parseCompleteOutput: async ({ text }) => text,
    parsePartialOutput: async ({ text }) => ({ partial: text }),
    createElementStreamTransform: () => undefined,
  };
}

function jsonResponseFormat(
  format: JsonResponseFormat,
  capabilities: ModelCapabilities,
): OutputInterface<string, string>["responseFormat"] {
  switch (capabilities.structuredOutput) {
    case "native":
      return Promise.resolve(asSchema(format.schema).jsonSchema).then((schema) => ({
        type: "json" as const,
        schema,
        name: format.name,
      }));
    case "json-mode":
      return Promise.resolve({ type: "json" as const });
    case "prompt":
      return Promise.resolve({ type: "text" as const });
    default:
      return assertNever(capabilities.structuredOutput);
  }
}

function formatWarning(warning: Warning): string {
  switch (warning.type) {
    case "unsupported":
    case "compatibility":
      return `${warning.type} feature "${warning.feature}"${warning.details ? `: ${warning.details}` : ""}`;
    case "deprecated":
      return `deprecated setting "${warning.setting}": ${warning.message}`;
    case "other":
      return warning.message;
    default:
      return assertNever(warning);
  }
}
