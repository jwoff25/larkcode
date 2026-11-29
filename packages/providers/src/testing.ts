/**
 * Test doubles for code that calls models: a scripted `ModelProvider` and fake `fetch` functions that speak the
 * Anthropic, OpenAI and Gemini wire formats. Exported as `@stepwise/providers/testing`; never used at runtime.
 */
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
    return jsonResponse(next.body, next.status);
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

/** A Gemini `generateContent` reply with one candidate. */
export function geminiTextReply(text: string, finishReason = "STOP"): unknown {
  return {
    candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason, index: 0 }],
    usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, totalTokenCount: 13 },
  };
}

/** A `ModelProvider` that replies with scripted responses in order and records each request. */
export function scriptedProvider(replies: Array<string | Partial<TextResponse>>): {
  provider: ModelProvider;
  requests: TextRequest[];
} {
  const requests: TextRequest[] = [];
  const queue = [...replies];
  const provider: ModelProvider = {
    id: "fake:model",
    capabilities: { maxContext: 1000, structuredOutput: "native" },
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
    requests.push(request);
    const text = reply(request);
    if (request.url.endsWith("/messages")) return jsonResponse(anthropicTextReply(text));
    if (request.url.endsWith("/chat/completions")) return jsonResponse(openAiTextReply(text));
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
