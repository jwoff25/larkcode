import type { z } from "zod";

/** An image sent to the model with a message, such as a screenshot the user attached in the chat. */
export interface MessageImage {
  /** `image/png`, `image/jpeg`, `image/gif` or `image/webp`. */
  mediaType: string;
  /** The image's bytes, base64-encoded. */
  data: string;
}

/** One turn of a conversation. System instructions travel separately, in `TextRequest.system`. */
export interface Message {
  role: "user" | "assistant";
  content: string;
  /**
   * Images sent after the text, for user messages only. Models that can't read images reject the request, so only
   * set them when the user attached some.
   */
  images?: readonly MessageImage[];
  /**
   * How many leading characters of `content` stay the same across the calls of one step: the request itself, before
   * what changes per call (an explore note, findings, the output contract). Providers that cache only where the
   * request marks it (Anthropic) mark the cache there; the others cache any repeated prefix on their own.
   */
  stablePrefixLength?: number;
}

/**
 * How a model is asked for JSON. `native`: the API is given the JSON Schema (constrained decoding or a forced tool).
 * `json-mode`: the API is told to answer with a JSON object, and the schema travels only in the prompt.
 * `prompt`: the API has no JSON setting (or doesn't document one), so only the prompt asks for JSON.
 */
export type StructuredOutputSupport = "native" | "json-mode" | "prompt";

/** What a model can do, so callers can size prompts and pick a role's model. */
export interface ModelCapabilities {
  /** Context window in tokens (input plus output). */
  maxContext: number;
  /** The most tokens one reply may take, when the config or the provider sets a limit. */
  maxOutput?: number;
  /**
   * How many tokens a wrapper around the model adds to every prompt (the project's instructions and skills), so
   * callers sizing a prompt can leave room for text they never see. Unset: none.
   */
  addedPromptTokens?: () => Promise<number>;
  structuredOutput: StructuredOutputSupport;
}

/** Asks the model for JSON matching `schema`; `name` is a short identifier some APIs show the model. */
export interface JsonResponseFormat {
  name: string;
  schema: z.ZodType;
}

/** One model call. */
export interface TextRequest {
  system: string;
  messages: readonly Message[];
  /** When set, the model is asked to answer with JSON. The reply is still returned as raw text: callers validate it. */
  json?: JsonResponseFormat;
  maxOutputTokens?: number;
  /** Aborts the request. The provider also applies its own timeout. */
  signal?: AbortSignal;
  /**
   * Receives the model's reasoning as it streams, for models that expose it (such as DeepSeek or Qwen thinking).
   * Never part of the reply text; models that keep their reasoning hidden never call it.
   */
  onReasoning?: (delta: string) => void;
  /**
   * Receives the reply text as it streams, so a client can show that a long answer is still coming. The whole reply
   * is still returned in `TextResponse.text`.
   */
  onText?: (delta: string) => void;
  /**
   * `false` asks a thinking model to answer straight away, without reasoning first, where the provider can switch
   * that off (DeepSeek, Qwen and the Token Plan). Others ignore it.
   */
  thinking?: false;
}

/** Token counts for one or more calls. Some providers don't report them, so all are optional. */
export interface TokenUsage {
  /** Every input token, cached or not. */
  inputTokens?: number;
  outputTokens?: number;
  /** The input tokens read from the provider's prompt cache, which cost a fraction of the rest. */
  cacheReadTokens?: number;
  /** The input tokens written to the prompt cache (Anthropic charges a little extra for them). */
  cacheWriteTokens?: number;
}

/** Why the model stopped: `length` means the reply was cut off at `maxOutputTokens`. */
export type FinishReason = "stop" | "length" | "content-filter" | "tool-calls" | "error" | "interrupted" | "other";

/** The model's reply to one `TextRequest`. */
export interface TextResponse {
  text: string;
  usage: TokenUsage;
  finishReason: FinishReason;
  /** Non-fatal notes from the API layer, such as an unsupported setting or a capped output limit. */
  warnings: readonly string[];
}

/**
 * A model that core can call, whatever API sits behind it. Adapters do one request per call and leave
 * schema validation to `generateObject`, so every provider gets the same parse-and-retry behaviour.
 */
export interface ModelProvider {
  /** `<provider>:<model>`, for logs and error messages. Never contains credentials. */
  readonly id: string;
  readonly capabilities: ModelCapabilities;
  /**
   * Sends one request and returns the reply text.
   * @throws ProviderRequestError when the API call fails, times out or is aborted.
   */
  generateText(request: TextRequest): Promise<TextResponse>;
}
