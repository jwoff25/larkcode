import type { ModelRef } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderConfigError, ProviderRequestError } from "./errors.js";
import { createProvider, DEFAULT_MAX_CONTEXT, OLLAMA_DEFAULT_BASE_URL } from "./factory.js";
import { generateObject } from "./structured.js";
import {
  anthropicTextReply,
  geminiTextReply,
  hangingFetch,
  openAiTextReply,
  type RecordedRequest,
  scriptedFetch,
} from "./testing.js";
import type { TextRequest } from "./types.js";

const KEYS = {
  ANTHROPIC_API_KEY: "sk-ant-test",
  OPENAI_API_KEY: "sk-openai-test",
  GOOGLE_GENERATIVE_AI_API_KEY: "g-test",
};
const AnswerSchema = z.strictObject({ answer: z.string() });
const ask = [{ role: "user", content: "What is the answer?" }] as const;
const textRequest: TextRequest = { system: "Be brief.", messages: [{ role: "user", content: "Hi" }] };
const anthropic: ModelRef = { provider: "anthropic", model: "claude-sonnet-4-5" };
const openai: ModelRef = { provider: "openai", model: "gpt-4.1" };
const ollama: ModelRef = { provider: "openai-compatible", model: "llama3", baseUrl: "http://localhost:11434/v1" };
const gemini: ModelRef = { provider: "google", model: "gemini-2.5-flash" };
const localOllama: ModelRef = { provider: "ollama", model: "qwen3" };

describe("createProvider: anthropic", () => {
  it("calls the Messages API with the key from ANTHROPIC_API_KEY and returns the reply", async () => {
    const { fetch, requests } = scriptedFetch([{ body: anthropicTextReply("Hello!") }]);
    const provider = createProvider(anthropic, { env: KEYS, fetch });

    const response = await provider.generateText(textRequest);

    expect(response).toEqual({
      text: "Hello!",
      usage: { inputTokens: 11, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 },
      finishReason: "stop",
      warnings: [],
    });
    expect(requests[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(requests[0]?.headers.get("x-api-key")).toBe("sk-ant-test");
    expect(requests[0]?.body).toMatchObject({
      model: "claude-sonnet-4-5",
      system: [{ type: "text", text: "Be brief." }],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
    });
  });

  it("marks the system prompt and the stable part of the first and last user messages for caching", async () => {
    const reply = {
      ...(anthropicTextReply("ok") as object),
      usage: { input_tokens: 100, output_tokens: 7, cache_read_input_tokens: 900, cache_creation_input_tokens: 50 },
    };
    const { fetch, requests } = scriptedFetch([{ body: reply }]);
    const provider = createProvider(anthropic, { env: KEYS, fetch });

    const response = await provider.generateText({
      system: "Be brief.",
      messages: [
        { role: "user", content: "The project.\n\nExplore note", stablePrefixLength: 12 },
        { role: "assistant", content: "{}" },
        { role: "user", content: "Fix these." },
      ],
    });

    const ephemeral = { cache_control: { type: "ephemeral" } };
    expect(requests[0]?.body).toMatchObject({
      system: [{ type: "text", text: "Be brief.", ...ephemeral }],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "The project.", ...ephemeral },
            { type: "text", text: "\n\nExplore note" },
          ],
        },
        { role: "assistant" },
        { role: "user", content: [{ type: "text", text: "Fix these.", ...ephemeral }] },
      ],
    });
    expect(response.usage).toMatchObject({ cacheReadTokens: 900, cacheWriteTokens: 50 });
  });

  it("passes the JSON Schema natively and returns the validated object", async () => {
    const { fetch, requests } = scriptedFetch([{ body: anthropicTextReply('{"answer":"42"}') }]);
    const provider = createProvider(anthropic, { env: KEYS, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result.value).toEqual({ answer: "42" });
    expect(requests[0]?.body).toMatchObject({
      output_config: { format: { type: "json_schema", schema: { properties: { answer: { type: "string" } } } } },
    });
  });

  it("reads the JSON from a forced tool call on models without native structured output", async () => {
    const reply = {
      ...(anthropicTextReply("") as object),
      content: [{ type: "tool_use", id: "toolu_1", name: "json", input: { answer: "42" } }],
      stop_reason: "tool_use",
    };
    const { fetch, requests } = scriptedFetch([{ body: reply }]);
    const provider = createProvider({ ...anthropic, model: "claude-3-5-haiku-latest" }, { env: KEYS, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result.value).toEqual({ answer: "42" });
    expect(requests[0]?.body).toMatchObject({ tools: [{ name: "json" }] });
  });

  it("uses apiKeyEnv and baseUrl when they are set", async () => {
    const { fetch, requests } = scriptedFetch([{ body: anthropicTextReply("ok") }]);
    const ref: ModelRef = { ...anthropic, apiKeyEnv: "WORK_KEY", baseUrl: "https://proxy.example.com/v1" };
    const provider = createProvider(ref, { env: { WORK_KEY: "sk-work" }, fetch });

    await provider.generateText(textRequest);

    expect(requests[0]?.url).toBe("https://proxy.example.com/v1/messages");
    expect(requests[0]?.headers.get("x-api-key")).toBe("sk-work");
  });

  it("applies maxOutputTokens from the config when the request sets none, and lets the request override it", async () => {
    const { fetch, requests } = scriptedFetch([{ body: anthropicTextReply("ok") }, { body: anthropicTextReply("ok") }]);
    const provider = createProvider({ ...anthropic, maxOutputTokens: 16_000 }, { env: KEYS, fetch });

    await provider.generateText(textRequest);
    await provider.generateText({ ...textRequest, maxOutputTokens: 500 });

    expect(requests[0]?.body).toMatchObject({ max_tokens: 16_000 });
    expect(requests[1]?.body).toMatchObject({ max_tokens: 500 });
  });
});

describe("images", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const withImage: TextRequest = {
    system: "Be brief.",
    messages: [{ role: "user", content: "What is this?", images: [{ mediaType: "image/png", data: PNG }] }],
  };

  it("sends a user message's images after its text, as Anthropic image blocks", async () => {
    const { fetch, requests } = scriptedFetch([{ body: anthropicTextReply("A dot.") }]);

    await createProvider(anthropic, { env: KEYS, fetch }).generateText(withImage);

    expect(requests[0]?.body).toMatchObject({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
          ],
        },
      ],
    });
  });

  it("sends them as data URLs to OpenAI-style APIs", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("A dot.") }]);

    await createProvider(openai, { env: KEYS, fetch }).generateText(withImage);

    expect(requests[0]?.body).toMatchObject({
      messages: [
        { role: "system", content: "Be brief." },
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
          ],
        },
      ],
    });
  });
});

describe("createProvider: openai", () => {
  it("calls Chat Completions with a bearer token and a non-strict JSON Schema", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply('{"answer":"42"}') }]);
    const provider = createProvider(openai, { env: KEYS, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result).toMatchObject({ value: { answer: "42" }, usage: { inputTokens: 13, outputTokens: 5 } });
    expect(requests[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer sk-openai-test");
    expect(requests[0]?.body).toMatchObject({
      model: "gpt-4.1",
      response_format: { type: "json_schema", json_schema: { name: "answer", strict: false } },
    });
  });

  it("sends a message's text whole, with the system prompt first, so OpenAI's own prefix cache applies", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);

    await createProvider(openai, { env: KEYS, fetch }).generateText({
      system: "Be brief.",
      messages: [{ role: "user", content: "The project.\n\nExplore note", stablePrefixLength: 12 }],
    });

    expect(requests[0]?.body).toMatchObject({
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "The project.\n\nExplore note" },
      ],
    });
  });

  it("speaks the reasoning-model dialect: developer role and max_completion_tokens", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
    const provider = createProvider(
      { provider: "openai", model: "o4-mini", maxOutputTokens: 2000 },
      { env: KEYS, fetch },
    );

    await provider.generateText(textRequest);

    expect(requests[0]?.body).toMatchObject({
      model: "o4-mini",
      max_completion_tokens: 2000,
      messages: [
        { role: "developer", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
    });
    expect(requests[0]?.body).not.toHaveProperty("max_tokens");
  });
});

describe("createProvider: google", () => {
  it("calls streamGenerateContent with the key from GOOGLE_GENERATIVE_AI_API_KEY in JSON mode", async () => {
    const { fetch, requests } = scriptedFetch([{ body: geminiTextReply('{"answer":"42"}') }]);
    const provider = createProvider(gemini, { env: KEYS, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result).toMatchObject({ value: { answer: "42" }, usage: { inputTokens: 9, outputTokens: 4 } });
    expect(requests[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    expect(requests[0]?.headers.get("x-goog-api-key")).toBe("g-test");
    expect(requests[0]?.body).toMatchObject({ generationConfig: { responseMimeType: "application/json" } });
    // The schema goes in the prompt, not in responseSchema, which accepts only part of JSON Schema.
    expect(requests[0]?.body).not.toHaveProperty("generationConfig.responseSchema");
  });

  it("fails clearly when the key is missing", () => {
    expect(() => createProvider(gemini, { env: {} })).toThrow("GOOGLE_GENERATIVE_AI_API_KEY is not set");
  });
});

describe("createProvider: what repeated input costs", () => {
  it("sends OpenAI a cache key, but not another server behind a custom address", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }, { body: openAiTextReply("ok") }]);
    const ref: ModelRef = { provider: "openai", model: "gpt-6.2-sol", apiKeyEnv: "KEY" };
    await createProvider(ref, { env: { KEY: "k" }, fetch }).generateText(textRequest);
    const proxied = { ...ref, baseUrl: "https://proxy.example.com/v1" };
    await createProvider(proxied, { env: { KEY: "k" }, fetch }).generateText(textRequest);

    expect(requests[0]?.body).toHaveProperty("prompt_cache_key", expect.stringMatching(/^larkcode-/));
    expect(requests[1]?.body).not.toHaveProperty("prompt_cache_key");
  });

  it.each<[string, ModelRef, boolean]>([
    ["Ollama on this computer", localOllama, true],
    ["a compatible server on this computer", ollama, true],
    ["Ollama elsewhere", { ...localOllama, baseUrl: "https://gpu.example.com/v1" }, false],
    ["a compatible server elsewhere", { ...ollama, baseUrl: "https://router.example.com/v1" }, false],
  ])("knows whether the model is local: %s", (_, ref, isLocal) => {
    expect(createProvider(ref, { env: {} }).capabilities.isLocal).toBe(isLocal);
  });
});

describe("createProvider: ollama", () => {
  it("calls the local server by default, without a key, in JSON mode", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply('{"answer":"42"}') }]);
    const provider = createProvider(localOllama, { env: {}, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result.value).toEqual({ answer: "42" });
    expect(requests[0]?.url).toBe(`${OLLAMA_DEFAULT_BASE_URL}/chat/completions`);
    expect(requests[0]?.headers.has("authorization")).toBe(false);
    expect(requests[0]?.body).toMatchObject({ model: "qwen3", response_format: { type: "json_object" } });
    expect(provider.id).toBe("ollama:qwen3");
    expect(provider.capabilities).toMatchObject({
      maxContext: DEFAULT_MAX_CONTEXT.ollama,
      structuredOutput: "json-mode",
    });
  });

  it("uses baseUrl and apiKeyEnv for a remote server", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
    const ref: ModelRef = { ...localOllama, baseUrl: "https://gpu.example.com/v1", apiKeyEnv: "OLLAMA_KEY" };
    const provider = createProvider(ref, { env: { OLLAMA_KEY: "k1" }, fetch });

    await provider.generateText(textRequest);

    expect(requests[0]?.url).toBe("https://gpu.example.com/v1/chat/completions");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer k1");
  });
});

describe("createProvider: openai-compatible", () => {
  it("calls the configured server in JSON mode without a key", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply('{"answer":"42"}') }]);
    const provider = createProvider(ollama, { env: {}, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result.value).toEqual({ answer: "42" });
    expect(requests[0]?.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(requests[0]?.headers.has("authorization")).toBe(false);
    expect(requests[0]?.body).toMatchObject({ response_format: { type: "json_object" } });
  });

  it("sends a key when apiKeyEnv names one", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
    const provider = createProvider({ ...ollama, apiKeyEnv: "ROUTER_KEY" }, { env: { ROUTER_KEY: "sk-r" }, fetch });

    await provider.generateText(textRequest);

    expect(requests[0]?.headers.get("authorization")).toBe("Bearer sk-r");
  });
});

describe("createProvider: configuration", () => {
  it("names the provider and model in its id, and reports capabilities", () => {
    const provider = createProvider(ollama, { env: {} });
    expect(provider.id).toBe("openai-compatible:llama3");
    expect(provider.capabilities).toMatchObject({
      maxContext: DEFAULT_MAX_CONTEXT["openai-compatible"],
      structuredOutput: "json-mode",
    });
    expect(createProvider({ ...anthropic, maxContext: 1_000_000 }, { env: KEYS }).capabilities).toMatchObject({
      maxContext: 1_000_000,
      structuredOutput: "native",
    });
  });

  it.each([
    ["anthropic", anthropic, {}, "ANTHROPIC_API_KEY is not set"],
    ["openai", openai, {}, "OPENAI_API_KEY is not set"],
    ["a blank key", anthropic, { ANTHROPIC_API_KEY: "  " }, "ANTHROPIC_API_KEY is not set"],
    ["a custom variable", { ...ollama, apiKeyEnv: "ROUTER_KEY" }, {}, "ROUTER_KEY is not set"],
  ] as const)("fails clearly when the key is missing (%s)", (_label, ref, env, message) => {
    expect(() => createProvider(ref, { env })).toThrow(ProviderConfigError);
    expect(() => createProvider(ref, { env })).toThrow(message);
  });
});

describe("request failures", () => {
  it("wraps API errors with the provider id and never echoes the key", async () => {
    const body = { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } };
    const { fetch } = scriptedFetch([{ status: 401, body }]);
    const provider = createProvider(anthropic, { env: KEYS, fetch });

    const error = await provider.generateText(textRequest).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(String(error)).toContain("anthropic:claude-sonnet-4-5: request failed");
    expect(String(error)).toContain("invalid x-api-key");
    expect(String(error)).not.toContain("sk-ant-test");
  });

  it("times out a request that never answers", async () => {
    const provider = createProvider(openai, { env: KEYS, fetch: hangingFetch, timeoutMs: 20 });
    const failure = provider.generateText(textRequest);
    await expect(failure).rejects.toThrow("openai:gpt-4.1: no reply for 0.02s; the model stopped responding");
    await expect(failure).rejects.toMatchObject({ hasStalled: true });
  });

  it("streams the reply, so a slow model that keeps sending outlasts the no-reply timeout", async () => {
    // Ten pieces 30 ms apart: 300 ms in all, against a 100 ms limit on silence.
    const { fetch, requests } = tricklingFetch(
      Array.from({ length: 10 }, (_, i) => `part${i} `),
      30,
    );
    const provider = createProvider(openai, { env: KEYS, fetch, timeoutMs: 100 });

    const response = await provider.generateText(textRequest);

    expect(response.text).toBe("part0 part1 part2 part3 part4 part5 part6 part7 part8 part9 ");
    expect(requests[0]?.body).toMatchObject({ stream: true });
  });

  it("stops a reply that streams past the overall limit", async () => {
    const { fetch } = tricklingFetch(
      Array.from({ length: 20 }, () => "x"),
      20,
    );
    const provider = createProvider(openai, { env: KEYS, fetch, timeoutMs: 1_000, maxRequestMs: 100 });

    await expect(provider.generateText(textRequest)).rejects.toThrow(
      "openai:gpt-4.1: request took longer than 0.1s while the model kept writing",
    );
  });

  it("stops when the caller aborts", async () => {
    const provider = createProvider(openai, { env: KEYS, fetch: hangingFetch });
    const controller = new AbortController();
    const pending = provider.generateText({ ...textRequest, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow("request was aborted");
  });

  it("returns API-layer warnings instead of printing them", async () => {
    const { fetch } = scriptedFetch([{ body: anthropicTextReply("ok") }]);
    // The SDK doesn't know this model, so it caps the output limit and says so.
    const provider = createProvider({ ...anthropic, model: "claude-unreleased" }, { env: KEYS, fetch });

    const response = await provider.generateText(textRequest);

    expect(response.warnings).toEqual([expect.stringContaining('compatibility feature "maxOutputTokens"')]);
  });
});

/** An OpenAI-style `fetch` that streams `pieces` of a reply, one every `intervalMs`, honouring the abort signal. */
function tricklingFetch(
  pieces: string[],
  intervalMs: number,
): { fetch: typeof globalThis.fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    const encoder = new TextEncoder();
    const chunk = (delta: object, finish: string | null) =>
      encoder.encode(
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let sent = 0;
        const next = () => {
          if (sent < pieces.length) {
            controller.enqueue(chunk({ content: pieces[sent] }, null));
            sent++;
            timer = setTimeout(next, intervalMs);
          } else {
            controller.enqueue(chunk({}, "stop"));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          }
        };
        next();
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          controller.error(init.signal?.reason);
        });
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  return { fetch, requests };
}
