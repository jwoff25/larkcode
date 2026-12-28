/**
 * Test doubles for code that calls models: a scripted `ModelProvider` and fake `fetch` functions that speak the
 * Anthropic, OpenAI and Gemini wire formats. Exported as `@larkcode/providers/testing`; never used at runtime.
 */
export * from "./testing-chatgpt.js";

import type { ModelProvider, TextRequest, TextResponse } from "./types.js";

/** One HTTP request a fake fetch received, with its JSON body parsed. */
export interface RecordedRequest {
  url: string;
  headers: Headers;
  body: unknown;
}

/** A `fetch` that answers with canned JSON responses in order and records what it was sent. */
export function scriptedFetch(responses: Array<{ status?: number; body: unknown }>): {
  fetch: typeof globalThis.fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const queue = [...responses];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    requests.push(recordRequest(input, init));
    const next = queue.shift();
    if (!next) throw new Error("scriptedFetch: no response left for this request");
    return replyResponse(requests.at(-1), next.body, next.status);
  };
  return { fetch, requests };
}

/** A `fetch` that never answers until its request is aborted, for timeout and cancellation tests. */
export const hangingFetch: typeof globalThis.fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return reject(new Error("hangingFetch needs an abort signal"));
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

/** An Anthropic Messages API reply whose content is one text block. */
export function anthropicTextReply(text: string, stopReason = "end_turn"): unknown {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "test-model",
    content: [{ type: "text", text }],
    stop_reason: stopReason,
    usage: { input_tokens: 11, output_tokens: 7 },
  };
}

/** An OpenAI Chat Completions reply with one choice. */
export function openAiTextReply(text: string, finishReason = "stop"): unknown {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 0,
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: finishReason }],
    usage: { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 },
  };
}

/** One tool call in a canned reply. */
export interface ReplyToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** An Anthropic reply that calls tools. */
export function anthropicToolReply(calls: readonly ReplyToolCall[]): unknown {
  return {
    ...(anthropicTextReply("", "tool_use") as object),
    content: calls.map((call) => ({ type: "tool_use", ...call })),
  };
}

/** An OpenAI Chat Completions reply that calls tools, with the `reasoning_content` DeepSeek and others add. */
export function openAiToolReply(calls: readonly ReplyToolCall[], reasoning?: string): unknown {
  const reply = openAiTextReply("", "tool_calls") as { choices: Array<{ message: Record<string, unknown> }> };
  const message = {
    role: "assistant",
    content: null,
    ...(reasoning === undefined ? {} : { reasoning_content: reasoning }),
    tool_calls: calls.map(({ id, name, input }, index) => ({
      index,
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(input) },
    })),
  };
  return { ...reply, choices: [{ ...reply.choices[0], message }] };
}

/** A Gemini reply that calls tools, with the thought signature its thinking models add. */
export function geminiToolReply(calls: readonly ReplyToolCall[], thoughtSignature = "sig"): unknown {
  const parts = calls.map(({ name, input }) => ({ functionCall: { name, args: input }, thoughtSignature }));
  return {
    ...(geminiTextReply("") as object),
    candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }],
  };
}

/** A Gemini `generateContent` reply with one candidate. */
export function geminiTextReply(text: string, finishReason = "STOP"): unknown {
  return {
    candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason, index: 0 }],
    usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, totalTokenCount: 13 },
  };
}

/** A context window no test prompt fills, so nothing is compacted unless a test asks for a smaller one. */
export const ROOMY_CONTEXT = 1_000_000;

/**
 * A `ModelProvider` that replies with scripted responses in order and records each request. It takes no tools unless
 * `toolCalls` is set.
 */
export function scriptedProvider(
  replies: Array<string | Partial<TextResponse>>,
  { maxContext = ROOMY_CONTEXT, toolCalls = false }: { maxContext?: number; toolCalls?: boolean } = {},
): {
  provider: ModelProvider;
  requests: TextRequest[];
} {
  const requests: TextRequest[] = [];
  const queue = [...replies];
  const provider: ModelProvider = {
    id: "fake:model",
    capabilities: { maxContext, structuredOutput: "native", toolCalls },
    async generateText(request) {
      // Snapshot the messages: the caller may append to its array after this call returns.
      requests.push({ ...request, messages: [...request.messages] });
      const next = queue.shift();
      if (next === undefined) throw new Error("scriptedProvider: no reply left");
      const reply = typeof next === "string" ? { text: next } : next;
      return { text: "", usage: {}, finishReason: "stop", warnings: [], ...reply };
    },
  };
  return { provider, requests };
}

/**
 * A `fetch` that answers every Anthropic (`/messages`) or OpenAI-style (`/chat/completions`) request in that API's
 * wire format, with the text `reply` returns for it. Order-independent, so it suits parallel calls.
 */
export function fakeModelServer(reply: (request: RecordedRequest) => string): {
  fetch: typeof globalThis.fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = recordRequest(input, init);
    // Without a body it isn't a model call, but a look at the server's list of models, which it doesn't have.
    if (request.body === undefined) return jsonResponse({ error: { message: "no list of models here" } }, 404);
    requests.push(request);
    const text = reply(request);
    if (request.url.endsWith("/messages")) return replyResponse(request, anthropicTextReply(text));
    if (request.url.endsWith("/chat/completions")) return replyResponse(request, openAiTextReply(text));
    return jsonResponse({ error: { message: `fakeModelServer: unknown endpoint ${request.url}` } }, 404);
  };
  return { fetch, requests };
}

function recordRequest(input: string | URL | Request, init: RequestInit | undefined): RecordedRequest {
  return {
    url: input instanceof Request ? input.url : String(input),
    headers: new Headers(init?.headers),
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
  };
}

/**
 * The canned reply `body` as the API would send it: JSON, or, when the request asked to stream, the same reply as
 * server-sent events in that API's streaming format. Error replies are always JSON, as the APIs send them.
 */
function replyResponse(request: RecordedRequest | undefined, body: unknown, status = 200): Response {
  const wantsStream =
    (request?.body as { stream?: unknown } | undefined)?.stream === true || /[:?]stream/i.test(request?.url ?? "");
  if (!wantsStream || status >= 400) return jsonResponse(body, status);
  const events = streamEvents(body);
  const text = events.map((event) => `${event.event ? `event: ${event.event}\n` : ""}data: ${event.data}\n\n`).join("");
  return new Response(text, { status, headers: { "content-type": "text/event-stream" } });
}

type SseEvent = { event?: string; data: string };

/** One reply in the OpenAI, Anthropic or Gemini format, as that API's stream of events. */
function streamEvents(body: unknown): SseEvent[] {
  const reply = body as Record<string, unknown>;
  if (Array.isArray(reply.choices)) return openAiEvents(reply);
  if (reply.type === "message") return anthropicEvents(reply);
  // Gemini streams a series of ordinary generateContent replies; one carries the whole answer.
  return [{ data: JSON.stringify(body) }];
}

function openAiEvents(reply: Record<string, unknown>): SseEvent[] {
  const choice = (reply.choices as Array<{ message: Record<string, unknown>; finish_reason: string }>)[0];
  const base = { id: reply.id, object: "chat.completion.chunk", created: 0, model: reply.model };
  return [
    { data: JSON.stringify({ ...base, choices: [{ index: 0, delta: choice?.message ?? {}, finish_reason: null }] }) },
    {
      data: JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: choice?.finish_reason ?? "stop" }],
        usage: reply.usage,
      }),
    },
    { data: "[DONE]" },
  ];
}

function anthropicEvents(reply: Record<string, unknown>): SseEvent[] {
  const { output_tokens, ...input } = reply.usage as { output_tokens: number; [field: string]: number };
  const content = reply.content as Array<Record<string, unknown>>;
  const event = (type: string, data: Record<string, unknown>): SseEvent => ({
    event: type,
    data: JSON.stringify({ type, ...data }),
  });
  const blocks = content.flatMap((block, index) => {
    const start = block.type === "tool_use" ? { ...block, input: {} } : { type: "text", text: "" };
    const delta =
      block.type === "tool_use"
        ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
        : { type: "text_delta", text: block.text };
    return [
      event("content_block_start", { index, content_block: start }),
      event("content_block_delta", { index, delta }),
      event("content_block_stop", { index }),
    ];
  });
  return [
    event("message_start", {
      message: {
        ...reply,
        content: [],
        stop_reason: null,
        usage: { ...input, output_tokens: 0 },
      },
    }),
    ...blocks,
    event("message_delta", {
      delta: { stop_reason: reply.stop_reason },
      usage: { output_tokens },
    }),
    event("message_stop", {}),
  ];
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
