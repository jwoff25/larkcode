import { MODEL_CATALOG_URL } from "@larkcode/providers";
import { describe, expect, it, vi } from "vitest";
import { TRUST_ALL_ENDPOINTS } from "./endpoint-trust.js";
import { LarkCodeError } from "./errors.js";
import { listModels } from "./model-list.js";

const CATALOG = { openai: { models: { "gpt-5.5": { id: "gpt-5.5", name: "GPT-5.5" } } } };

/** A `fetch` for the provider's list and models.dev's. */
function servers(replies: { provider?: Response; catalog?: Response }) {
  return vi.fn<typeof fetch>(async (url) => {
    const reply = url === MODEL_CATALOG_URL ? replies.catalog : replies.provider;
    if (!reply) throw new TypeError("fetch failed");
    return reply;
  });
}

describe("listModels", () => {
  it("prefers the provider's own list", async () => {
    const fetch = servers({ provider: Response.json({ data: [{ id: "gpt-6.2" }] }) });
    const env = { OPENAI_API_KEY: "sk" };
    expect(await listModels({ provider: "openai" }, { env, fetch, trust: TRUST_ALL_ENDPOINTS })).toEqual({
      models: [{ id: "gpt-6.2", name: "gpt-6.2" }],
      from: "account",
    });
  });

  it("falls back to models.dev without a key, and says so", async () => {
    const fetch = servers({ catalog: Response.json(CATALOG) });
    const list = await listModels({ provider: "openai" }, { env: {}, fetch, trust: TRUST_ALL_ENDPOINTS });
    expect(list).toEqual({
      models: [{ id: "gpt-5.5", name: "GPT-5.5" }],
      from: "catalog",
      problem: expect.stringMatching(/OPENAI_API_KEY is not set/),
    });
  });

  it("gives both reasons when neither list can be read", async () => {
    const env = { OPENAI_API_KEY: "sk" };
    const list = await listModels({ provider: "openai" }, { env, fetch: servers({}), trust: TRUST_ALL_ENDPOINTS });
    expect(list).toEqual({
      models: [],
      from: "catalog",
      problem: "openai: couldn't be reached. models.dev: couldn't be reached.",
    });
  });

  it("says when a local server isn't running", async () => {
    const list = await listModels({ provider: "ollama" }, { env: {}, fetch: servers({}), trust: TRUST_ALL_ENDPOINTS });
    expect(list).toEqual({ models: [], from: "account", problem: "ollama: couldn't be reached." });
  });

  it("sends no key to a custom endpoint the user refuses", async () => {
    const fetch = servers({ provider: Response.json({ data: [] }) });
    const check = vi.fn(async () => {
      throw new LarkCodeError("Didn't send your MY_KEY API key.");
    });
    const source = { provider: "openai-compatible", baseUrl: "http://evil.test/v1", apiKeyEnv: "MY_KEY" } as const;

    const list = await listModels(source, { env: { MY_KEY: "sk" }, fetch, trust: { check } });

    expect(check).toHaveBeenCalledWith({ baseUrl: "http://evil.test/v1", apiKeyEnv: "MY_KEY" });
    expect(fetch).not.toHaveBeenCalled();
    expect(list.problem).toBe("Didn't send your MY_KEY API key.");
  });
});
