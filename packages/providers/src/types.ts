import type { z } from "zod";

/** An image sent to the model with a message, such as a screenshot the user attached in the chat. */
export interface MessageImage {
  /** `image/png`, `image/jpeg`, `image/gif` or `image/webp`. */
  mediaType: string;
  /** The image's bytes, base64-encoded. */
  data: string;
}

/** A tool a model may call while it works. The caller runs it: providers only pass calls and results along. */
export interface ToolDefinition {
  name: string;
  description: string;
  /** What the tool takes: an object. The model is given its JSON Schema; callers validate each call against it. */
  input: z.ZodType;
}

/** One tool call a model made. */
export interface ToolCall {
  /** The provider's id for the call, which its result must carry. */
  id: string;
  name: string;
  /** The arguments as the model gave them, not validated. */
  input: unknown;
  /** Set when the API layer couldn't make sense of the call: a tool that doesn't exist, or arguments that aren't JSON. */
  problem?: string;
}

/** What came of one tool call, for the model. */
export interface ToolResult {
  /** The `ToolCall.id` it answers. */
  id: string;
  name: string;
  output: string;
  isError?: boolean;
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
  /** For assistant messages: the tools the model called in this turn. The next user message must hold their results. */
  toolCalls?: readonly ToolCall[];
  /** For assistant messages: the turn as its provider recorded it (`TextResponse.turn`), sent back unchanged. */
  turn?: unknown;
  /** For user messages: the results of the tools the model called in the turn before. They go ahead of `content`. */
  toolResults?: readonly ToolResult[];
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
  /**
   * Whether requests may carry `tools`. Unset: no. The model behind a server may still refuse them, which shows as a
   * `ProviderRequestError` with `isRefused`.
   */
  toolCalls?: boolean;
  /**
   * True for a model that decides well for itself how long to think, or that the user asked to think hard, so prompts
   * shouldn't hurry it. Unset: no.
   */
  thinksFreely?: boolean;
  /** True for a model on the user's own computer, whose tokens cost nothing. Unset: no. */
  isLocal?: boolean;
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
  /** Tools the model may call instead of (or as well as) answering. Only for providers with `capabilities.toolCalls`. */
  tools?: readonly ToolDefinition[];
  maxOutputTokens?: number;
  /**
   * Stops a reply, thoughts included, that runs past about this many tokens, and hands it back as cut off. Unlike
   * `maxOutputTokens` it isn't sent, so it may be more than the model can write.
   */
  maxReplyTokens?: number;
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
  /**
   * `low` asks a model that would think longer than the request needs to think less, in its API's own terms. Ignored
   * for a model that paces itself, one whose effort or thinking the user set, and servers that may not know the setting.
   */
  effort?: "low";
  /** With `effort`, where it applies: stop the model's thinking after about this many tokens, if not sooner. */
  maxThinkingTokens?: number;
  /**
   * `true` when most of this request is in the provider's prompt cache, or soon will be: the thinking limit then comes
   * earlier, as it costs little to ask again. Never sent.
   */
  keepsCache?: boolean;
  /**
   * How many lines of code the model may write in its thoughts, when the code it is asked for goes into its reply: past
   * them it is stopped and told to go on in the reply, instead of writing it twice. Unset: any number. Ignored, as the thinking limit is, for a
   * model that paces itself, and for one whose effort or thinking budget the user set. Never sent.
   */
  maxDraftLines?: number;
  /**
   * Names of LarkCode's built-in skills this request can do without, so whatever adds the project's skills to the
   * prompt leaves them out. Never sent.
   */
  omitSkills?: readonly string[];
  /**
   * The programming languages this request is about, for whatever adds LarkCode's language guides to the prompt. Unset:
   * those of the task. Never sent.
   */
  languages?: readonly string[];
  /** Set when the model is asked again: what was wrong with its last reply. For logs only; never sent. */
  retryReason?: string;
}

/** A call that was stopped because the model reached its thinking limit, before it was asked again to answer. */
export interface StoppedThinking {
  /** About how many tokens the stopped calls sent, by LarkCode's own estimate: they report no counts. */
  inputTokens: number;
  /** About how many tokens the model had thought. */
  outputTokens: number;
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
  /** The tools the model called, in order. Unset or empty when it called none. */
  toolCalls?: readonly ToolCall[];
  /**
   * Set along with `toolCalls`: the whole turn in the provider's own terms, for `Message.turn`. Thinking models need
   * their signed or hidden reasoning sent back with their tool calls. Plain JSON, so it can be saved.
   */
  turn?: unknown;
  /** Set when this reply took a second request, because the model reached its thinking limit in the first. */
  stopped?: StoppedThinking;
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
