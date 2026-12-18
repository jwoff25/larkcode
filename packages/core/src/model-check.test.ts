import { fakeModelServer } from "@larkcode/providers/testing";
import { type Config, defaultConfig, type ModelRef } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { TRUST_ALL_ENDPOINTS } from "./endpoint-trust.js";
import { checkModels, MODEL_CHECK_REQUEST, modelCheckPrompt, modelCheckTargets } from "./model-check.js";
import { createProviderOrExplain, runRole } from "./roles.js";

const validPlan = JSON.stringify({
  steps: [
    { title: "Add reverseWords", intent: "Split, reverse and join the words.", kind: "code", estLines: 12 },
    { title: "Test reverseWords", intent: "Cover empty, one-word and spaced input.", kind: "test", estLines: 25 },
  ],
});
const anthropic: ModelRef = { provider: "anthropic", model: "claude-sonnet-4-5" };
const compatible: ModelRef = { provider: "openai-compatible", model: "llama3", baseUrl: "http://localhost:11434/v1" };
const env = { ANTHROPIC_API_KEY: "sk-ant-test" };

function configWith(models: Config["models"]): Config {
  return { ...defaultConfig(), models };
}

describe("one role prompt on two providers", () => {
  it("passes schema validation through both the Anthropic and the OpenAI-compatible adapters", async () => {
    // Each API returns the plan wrapped differently; both must parse to the same validated value.
    const server = fakeModelServer((request) =>
      request.url.endsWith("/messages") ? validPlan : `Here is the plan:\n\`\`\`json\n${validPlan}\n\`\`\``,
    );
    const options = { env, fetch: server.fetch, trust: TRUST_ALL_ENDPOINTS };

    const values = [];
    for (const ref of [anthropic, compatible]) {
      const provider = createProviderOrExplain(ref, options);
      values.push((await runRole(provider, modelCheckPrompt, { request: MODEL_CHECK_REQUEST })).value);
    }

    expect(values).toEqual([JSON.parse(validPlan), JSON.parse(validPlan)]);
    expect(server.requests.map((r) => r.url)).toEqual([
      "https://api.anthropic.com/v1/messages",
      "http://localhost:11434/v1/chat/completions",
    ]);
  });
});

describe("modelCheckTargets", () => {
  it("lists each distinct model once with every role that uses it", () => {
    const config = configWith({ planner: anthropic, chunker: compatible, reconciler: { ...anthropic } });
    expect(modelCheckTargets(config)).toEqual([
      { ref: anthropic, roles: ["planner", "reconciler"] },
      { ref: compatible, roles: ["chunker"] },
    ]);
  });

  it("treats the same model with different settings as different targets", () => {
    const config = configWith({ planner: anthropic, chunker: { ...anthropic, apiKeyEnv: "OTHER_KEY" } });
    expect(modelCheckTargets(config)).toHaveLength(2);
  });

  it("returns nothing when no models are configured", () => {
    expect(modelCheckTargets(defaultConfig())).toEqual([]);
  });
});

describe("checkModels", () => {
  it("reports success with attempts, step count and usage", async () => {
    const { fetch } = fakeModelServer(() => validPlan);

    const [result] = await checkModels([{ ref: anthropic, roles: ["planner"] }], {
      env,
      fetch,
      trust: TRUST_ALL_ENDPOINTS,
    });

    expect(result).toEqual({
      ref: anthropic,
      roles: ["planner"],
      ok: true,
      attempts: 1,
      stepCount: 2,
      usage: { inputTokens: 11, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 },
      warnings: [],
    });
  });

  it("reports each failure without hiding the other models' results", async () => {
    const { fetch } = fakeModelServer((request) => (request.url.endsWith("/messages") ? validPlan : "not json"));
    const targets = [
      { ref: anthropic, roles: ["planner" as const] },
      { ref: compatible, roles: ["chunker" as const] },
      { ref: { provider: "openai" as const, model: "gpt-x" }, roles: ["explainer" as const] },
    ];

    const results = await checkModels(targets, { env, fetch, trust: TRUST_ALL_ENDPOINTS });

    expect(results.map((r) => r.ok)).toEqual([true, false, false]);
    expect(results[1]).toMatchObject({ error: expect.stringContaining("gave no valid output after 3 attempt(s)") });
    expect(results[2]).toMatchObject({ error: expect.stringContaining("OPENAI_API_KEY is not set") });
  });
});
