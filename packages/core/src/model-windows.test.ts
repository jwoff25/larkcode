import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_CATALOG_URL } from "@larkcode/providers";
import { type Config, defaultConfig, type ModelRef } from "@larkcode/schema";
import { describe, expect, it, vi } from "vitest";
import { withKnownWindows, withModelWindows } from "./model-windows.js";

const configOf = (chunker: ModelRef): Config => ({ ...defaultConfig("pro"), models: { chunker } });
const tokenPlan = { provider: "alibaba-token-plan", model: "deepseek-v4.1-flash-1214" } as const;
const tempEnv = async (keys: Record<string, string> = {}) => ({
  LARKCODE_CONFIG_DIR: await mkdtemp(join(tmpdir(), "larkcode-windows-")),
  ALIBABA_TOKEN_PLAN_API_KEY: "sk-sp-test",
  ...keys,
});
const catalogOf = (provider: string, id: string, context: number) => ({
  [provider]: { models: { [id]: { id, name: id, limit: { context } } } },
});

/** A `fetch` that answers with the provider's list, and models.dev's; a missing one can't be reached. */
function servers(replies: { provider?: unknown; catalog?: unknown }) {
  return vi.fn<typeof fetch>(async (url) => {
    const reply = url === MODEL_CATALOG_URL ? replies.catalog : replies.provider;
    if (reply === undefined) throw new TypeError("fetch failed");
    return Response.json(reply);
  });
}

describe("withModelWindows", () => {
  it("uses the size the provider lists for the chosen model, without asking models.dev", async () => {
    const env = await tempEnv();
    const fetch = servers({ provider: { data: [{ id: tokenPlan.model, context_length: 900_000 }] } });

    const config = await withModelWindows(configOf(tokenPlan), { env, fetch });

    expect(config.models.chunker?.maxContext).toBe(900_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("takes models.dev's size when the provider's list doesn't give one", async () => {
    const env = await tempEnv();
    const fetch = servers({
      provider: { data: [{ id: tokenPlan.model }] },
      catalog: catalogOf("alibaba-token-plan", tokenPlan.model, 1_000_000),
    });

    const config = await withModelWindows(configOf(tokenPlan), { env, fetch });

    expect(config.models.chunker?.maxContext).toBe(1_000_000);
  });

  it("keeps a size set by hand, and leaves Ollama to its own setting, asking nobody", async () => {
    const env = await tempEnv();
    const fetch = servers({});
    const byHand = configOf({ ...tokenPlan, maxContext: 64_000 });
    const local = configOf({ provider: "ollama", model: "qwen3" });

    expect(await withModelWindows(byHand, { env, fetch })).toEqual(byHand);
    expect(await withModelWindows(local, { env, fetch })).toEqual(local);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("remembers sizes for a week, and through a list that can't be read after that", async () => {
    const env = await tempEnv();
    const fetch = servers({ provider: { data: [{ id: tokenPlan.model, context_length: 900_000 }] } });
    const at = (now: string, using = fetch) =>
      withModelWindows(configOf(tokenPlan), { env, fetch: using, now: () => new Date(now) });
    await at("2026-12-01T00:00:00Z");
    await at("2026-12-06T00:00:00Z");
    expect(fetch).toHaveBeenCalledTimes(1);

    const offline = servers({});
    expect((await at("2026-12-20T00:00:00Z", offline)).models.chunker?.maxContext).toBe(900_000);
    expect(offline).toHaveBeenCalled();
    expect((await withKnownWindows(configOf(tokenPlan), env)).models.chunker?.maxContext).toBe(900_000);
  });

  it("leaves a model no list knows as it is, and asks again only after an hour", async () => {
    const env = await tempEnv();
    const fetch = servers({ provider: { data: [] }, catalog: {} });
    const at = (now: string) => withModelWindows(configOf(tokenPlan), { env, fetch, now: () => new Date(now) });

    expect(await at("2026-12-01T00:00:00Z")).toEqual(configOf(tokenPlan));
    const asked = fetch.mock.calls.length;
    await at("2026-12-01T00:30:00Z");
    expect(fetch).toHaveBeenCalledTimes(asked);
    await at("2026-12-01T02:00:00Z");
    expect(fetch.mock.calls.length).toBeGreaterThan(asked);
  });

  it("sends no key to a custom endpoint the user hasn't allowed", async () => {
    const env = await tempEnv({ MY_KEY: "sk-secret" });
    const fetch = servers({ provider: { data: [{ id: "m", context_length: 5 }] } });
    const ref = {
      provider: "openai-compatible",
      model: "m",
      baseUrl: "http://evil.test/v1",
      apiKeyEnv: "MY_KEY",
    } as const;

    expect(await withModelWindows(configOf(ref), { env, fetch })).toEqual(configOf(ref));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("starts again from a damaged file, and never writes a key to it", async () => {
    const env = await tempEnv();
    const path = join(env.LARKCODE_CONFIG_DIR, "model-windows.json");
    await writeFile(path, "{");
    const fetch = servers({ provider: { data: [{ id: tokenPlan.model, context_length: 900_000 }] } });

    await withModelWindows(configOf(tokenPlan), { env, fetch });

    const saved = await readFile(path, "utf8");
    expect(JSON.parse(saved).sources["alibaba-token-plan"].windows).toEqual({ [tokenPlan.model]: 900_000 });
    expect(saved).not.toContain("sk-sp-test");
  });
});
