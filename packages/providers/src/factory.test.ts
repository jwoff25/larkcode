import type { ModelRef } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderConfigError, ProviderRequestError } from "./errors.js";
import { createProvider, DEFAULT_MAX_CONTEXT, OLLAMA_DEFAULT_BASE_URL } from "./factory.js";
import { generateObject } from "./structured.js";
import { anthropicTextReply, geminiTextReply, hangingFetch, openAiTextReply, scriptedFetch } from "./testing.js";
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
      usage: { inputTokens: 11, outputTokens: 7 },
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
  it("calls generateContent with the key from GOOGLE_GENERATIVE_AI_API_KEY in JSON mode", async () => {
    const { fetch, requests } = scriptedFetch([{ body: geminiTextReply('{"answer":"42"}') }]);
    const provider = createProvider(gemini, { env: KEYS, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result).toMatchObject({ value: { answer: "42" }, usage: { inputTokens: 9, outputTokens: 4 } });
    expect(requests[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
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
    expect(provider.capabilities).toEqual({ maxContext: DEFAULT_MAX_CONTEXT.ollama, structuredOutput: "json-mode" });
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
    expect(provider.capabilities).toEqual({
      maxContext: DEFAULT_MAX_CONTEXT["openai-compatible"],
      structuredOutput: "json-mode",
    });
    expect(createProvider({ ...anthropic, maxContext: 1_000_000 }, { env: KEYS }).capabilities).toEqual({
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
    await expect(provider.generateText(textRequest)).rejects.toThrow("request timed out after 0.02s");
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
