import type { ProviderKind } from "@larkcode/schema";
import { describe, expect, it, vi } from "vitest";
import { ProviderConfigError } from "./errors.js";
import { listCatalogModels, listProviderModels, MODEL_CATALOG_URL } from "./model-list.js";

const KEYS = {
  ANTHROPIC_API_KEY: "sk-ant",
  OPENAI_API_KEY: "sk-openai",
  GOOGLE_GENERATIVE_AI_API_KEY: "g-key",
  DEEPSEEK_API_KEY: "sk-ds",
  DASHSCOPE_API_KEY: "sk-qwen",
  ALIBABA_TOKEN_PLAN_API_KEY: "sk-sp-1",
  MOONSHOT_API_KEY: "sk-kimi",
  ZAI_API_KEY: "sk-glm",
  MINIMAX_API_KEY: "sk-mm",
};

/** A `fetch` that always answers with `reply`. */
function answering(reply: unknown, status = 200) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify(reply), { status }));
}

describe("listProviderModels", () => {
  it.each<[ProviderKind, string, Record<string, string>]>([
    ["openai", "https://api.openai.com/v1/models", { authorization: "Bearer sk-openai" }],
    ["deepseek", "https://api.deepseek.com/models", { authorization: "Bearer sk-ds" }],
    ["qwen", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models", { authorization: "Bearer sk-qwen" }],
    [
      "alibaba-token-plan",
      "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/models",
      { authorization: "Bearer sk-sp-1" },
    ],
    ["kimi", "https://api.moonshot.ai/v1/models", { authorization: "Bearer sk-kimi" }],
    ["glm", "https://api.z.ai/api/paas/v4/models", { authorization: "Bearer sk-glm" }],
    ["minimax", "https://api.minimax.io/v1/models", { authorization: "Bearer sk-mm" }],
    ["ollama", "http://localhost:11434/v1/models", {}],
  ])("asks %s's own API", async (provider, url, headers) => {
    const fetch = answering({ data: [{ id: "a-model" }] });

    expect(await listProviderModels({ provider }, { env: KEYS, fetch })).toEqual([{ id: "a-model", name: "a-model" }]);
    expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ headers, redirect: "error" }));
  });

  it("reads Anthropic's names and context sizes", async () => {
    const fetch = answering({
      data: [{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", max_input_tokens: 1_000_000 }],
    });

    expect(await listProviderModels({ provider: "anthropic" }, { env: KEYS, fetch })).toEqual([
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", contextWindow: 1_000_000 },
    ]);
    expect(fetch).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/models?limit=1000",
      expect.objectContaining({ headers: { "x-api-key": "sk-ant", "anthropic-version": "2023-06-01" } }),
    );
  });

  it("reads Google's list, leaving out models that don't generate content", async () => {
    const generateContent = ["generateContent"];
    const fetch = answering({
      models: [
        {
          name: "models/gemini-3.5-flash",
          displayName: "Gemini 3.5 Flash",
          inputTokenLimit: 1_048_576,
          supportedGenerationMethods: generateContent,
        },
        { name: "models/gemini-embedding-2", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-3.5-flash-image", supportedGenerationMethods: generateContent },
      ],
    });

    expect(await listProviderModels({ provider: "google" }, { env: KEYS, fetch })).toEqual([
      { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash", contextWindow: 1_048_576 },
    ]);
    expect(fetch).toHaveBeenCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
      expect.objectContaining({ headers: { "x-goog-api-key": "g-key" } }),
    );
  });

  it("puts the newest first and leaves out models that don't write text", async () => {
    const data = [
      { id: "gpt-5.5", created: 1 },
      { id: "text-embedding-3-large", created: 5 },
      { id: "gpt-4o-audio-preview", created: 5 },
      { id: "whisper-1", created: 5 },
      { id: "gpt-6.2", created: 3 },
    ];
    const models = await listProviderModels({ provider: "openai" }, { env: KEYS, fetch: answering({ data }) });
    expect(models.map((model) => model.id)).toEqual(["gpt-6.2", "gpt-5.5"]);
  });

  it("uses the entry's own endpoint and key variable", async () => {
    const fetch = answering({ data: [] });
    const source = {
      provider: "openai-compatible",
      baseUrl: "http://localhost:1234/v1/",
      apiKeyEnv: "MY_KEY",
    } as const;

    await listProviderModels(source, { env: { MY_KEY: "k" }, fetch });

    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:1234/v1/models",
      expect.objectContaining({ headers: { authorization: "Bearer k" } }),
    );
  });

  it("asks nothing without a key", async () => {
    const fetch = answering({ data: [] });
    await expect(listProviderModels({ provider: "openai" }, { env: {}, fetch })).rejects.toThrow(ProviderConfigError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("says what went wrong without repeating the reply, which may quote the key", async () => {
    const list = (reply: unknown, status?: number) =>
      listProviderModels({ provider: "openai" }, { env: KEYS, fetch: answering(reply, status) });

    await expect(list({ error: "bad key sk-openai" }, 401)).rejects.toThrow(
      "openai: didn't accept the API key (HTTP 401)",
    );
    await expect(list({}, 404)).rejects.toThrow("openai: HTTP 404");
    await expect(list({ models: "?" })).rejects.toThrow("wasn't in the expected form");
    const offline = vi.fn<typeof fetch>(async () => Promise.reject(new TypeError("fetch failed")));
    await expect(listProviderModels({ provider: "ollama" }, { env: {}, fetch: offline })).rejects.toThrow(
      "ollama: couldn't be reached",
    );
  });
});

describe("listCatalogModels", () => {
  const model = (id: string, release_date: string, extra = {}) => ({
    [id]: { id, name: id.toUpperCase(), release_date, modalities: { output: ["text"] }, ...extra },
  });

  it("lists a provider's current text models from models.dev, newest first, sending nothing else", async () => {
    const fetch = answering({
      zai: {
        models: {
          ...model("glm-5", "2026-02-01"),
          ...model("glm-5.4", "2026-11-01", { limit: { context: 200_000 } }),
          ...model("glm-4", "2024-01-01", { status: "deprecated" }),
          ...model("glm-picture", "2026-11-01", { modalities: { output: ["image"] } }),
        },
      },
      other: "whatever",
    });

    expect(await listCatalogModels({ provider: "glm" }, { fetch })).toEqual([
      { id: "glm-5.4", name: "GLM-5.4", contextWindow: 200_000 },
      { id: "glm-5", name: "GLM-5" },
    ]);
    expect(fetch).toHaveBeenCalledWith(MODEL_CATALOG_URL, expect.objectContaining({ headers: {} }));
  });

  it("tells a provider's mainland-China service from its global one", async () => {
    const fetch = answering({
      moonshotai: { models: model("kimi-global", "2026-01-01") },
      "moonshotai-cn": { models: model("kimi-china", "2026-01-01") },
    });
    const china = await listCatalogModels({ provider: "kimi", baseUrl: "https://api.moonshot.cn/v1" }, { fetch });
    expect(china?.map((m) => m.id)).toEqual(["kimi-china"]);
  });

  it("has nothing to offer for local, custom and ChatGPT plan models", async () => {
    const fetch = answering({});
    for (const provider of ["ollama", "openai-compatible", "chatgpt"] as const) {
      expect(await listCatalogModels({ provider }, { fetch })).toBeUndefined();
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
