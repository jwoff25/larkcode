import { assertNever } from "@larkcode/schema";
import { asSchema, type LanguageModel, type ModelMessage, type OutputInterface, streamText, type Warning } from "ai";
import { errorMessage, ProviderRequestError } from "./errors.js";
import type {
  JsonResponseFormat,
  Message,
  ModelCapabilities,
  ModelProvider,
  TextRequest,
  TextResponse,
} from "./types.js";

/**
 * How long a model call may go without sending anything (no reply yet, or a pause mid-reply) before it is aborted.
 * Replies stream, so a slow thinking model that keeps producing reasoning or text never hits it.
 */
export const DEFAULT_TIMEOUT_MS = 180_000;

/** The most one model call may take in all, however steadily it streams, including the SDK's own retries. */
export const MAX_REQUEST_MS = 30 * 60_000;

/** Retries the AI SDK makes, with backoff, for transient API errors such as 429, 5xx and dropped connections. */
const TRANSIENT_RETRIES = 2;

type ProviderOptions = Parameters<typeof streamText>[0]["providerOptions"];

/** What `createAiSdkProvider` needs to wrap an AI SDK model. */
export interface AiSdkProviderOptions {
  id: string;
  model: LanguageModel;
  capabilities: ModelCapabilities;
  /** Passed through to the AI SDK as `providerOptions`. */
  providerOptions?: ProviderOptions;
  /** Overrides `DEFAULT_TIMEOUT_MS`: how long the call may go without sending anything. */
  timeoutMs?: number;
  /** Overrides `MAX_REQUEST_MS`, for tests. */
  maxRequestMs?: number;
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
    const total = AbortSignal.timeout(options.maxRequestMs ?? MAX_REQUEST_MS);
    const idle = idleTimer(timeoutMs);
    const signals = [total, idle.signal, ...(request.signal ? [request.signal] : [])];
    const signal = AbortSignal.any(signals);
    const warnings: string[] = [];
    try {
      // Streamed rather than sent whole, so a long reply from a thinking model only times out when it stalls.
      const result = streamText({
        model,
        system: request.system,
        messages: request.messages.map(toModelMessage),
        maxOutputTokens: request.maxOutputTokens ?? options.defaultMaxOutputTokens,
        maxRetries: TRANSIENT_RETRIES,
        abortSignal: signal,
        providerOptions,
        // Collected and returned rather than printed, so clients decide whether to show them.
        onWarning: (event) => warnings.push(...event.warnings.map(formatWarning)),
        // Errors are thrown from the stream below instead of logged.
        onError: () => {},
        ...(request.json ? { output: rawJsonOutput(request.json, capabilities) } : {}),
      });
      for await (const part of result.fullStream) {
        idle.reset();
        if (part.type === "error") throw part.error;
        if (part.type === "reasoning-delta" && part.text !== "") request.onReasoning?.(part.text);
        else if (part.type === "text-delta" && part.text !== "") request.onText?.(part.text);
      }
      const [text, finishReason, usage] = await Promise.all([result.text, result.finishReason, result.totalUsage]);
      return {
        text,
        usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
        finishReason,
        warnings,
      };
    } catch (err) {
      if (idle.signal.aborted) {
        throw new ProviderRequestError(id, `no reply for ${formatSeconds(timeoutMs)}; the model stopped responding`, {
          cause: err,
        });
      }
      if (total.aborted) {
        const limit = formatSeconds(options.maxRequestMs ?? MAX_REQUEST_MS);
        throw new ProviderRequestError(
          id,
          `request took longer than ${limit} while the model kept writing; it may be stuck repeating itself. ` +
            "Try again, or set a lower maxOutputTokens for this model",
          { cause: err },
        );
      }
      if (request.signal?.aborted) throw new ProviderRequestError(id, "request was aborted", { cause: err });
      throw new ProviderRequestError(id, `request failed: ${errorMessage(err)}`, { cause: err });
    } finally {
      idle.stop();
    }
  }

  return { id, capabilities, generateText: generate };
}

/** A message in the AI SDK's shape: a user message with images becomes its text followed by one part per image. */
export function toModelMessage(message: Message): ModelMessage {
  if (message.role === "assistant") return { role: "assistant", content: message.content };
  const images = message.images ?? [];
  if (images.length === 0) return { role: "user", content: message.content };
  return {
    role: "user",
    content: [
      { type: "text", text: message.content },
      ...images.map((image) => ({ type: "image" as const, image: image.data, mediaType: image.mediaType })),
    ],
  };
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

/** An abort signal that fires after `ms` without a `reset`. */
function idleTimer(ms: number): { signal: AbortSignal; reset: () => void; stop: () => void } {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error(`no reply for ${ms} ms`)), ms);
  };
  reset();
  return { signal: controller.signal, reset, stop: () => clearTimeout(timer) };
}

/** "180s", or "30 min" for whole minutes. */
function formatSeconds(ms: number): string {
  return ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000}s`;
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
