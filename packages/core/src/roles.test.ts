import { ProviderRequestError } from "@stepwise/providers";
import { scriptedProvider } from "@stepwise/providers/testing";
import { defaultConfig } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TRUST_ALL_ENDPOINTS } from "./endpoint-trust.js";
import { StepwiseError } from "./errors.js";
import { providerForRole, type RolePrompt, runRole } from "./roles.js";

const echoPrompt: RolePrompt<{ topic: string }, { summary: string }> = {
  role: "explainer",
  name: "summary",
  system: "Summarise the topic.",
  schema: z.strictObject({ summary: z.string() }),
  render: ({ topic }) => [{ role: "user", content: `Topic: ${topic}` }],
};

describe("runRole", () => {
  it("renders the input, validates the output and returns it", async () => {
    const { provider, requests } = scriptedProvider(['{"summary":"Short."}']);

    const result = await runRole(provider, echoPrompt, { topic: "parsers" });

    expect(result.value).toEqual({ summary: "Short." });
    expect(requests[0]?.messages).toEqual([{ role: "user", content: "Topic: parsers" }]);
    expect(requests[0]?.system).toContain("Summarise the topic.");
  });

  it("turns exhausted retries into a StepwiseError naming the role", async () => {
    const { provider } = scriptedProvider(["no", "still no"]);

    const error = await runRole(provider, echoPrompt, { topic: "x" }, { maxAttempts: 2 }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StepwiseError);
    expect(String(error)).toContain("The explainer model failed. fake:model gave no valid output after 2 attempt(s)");
  });

  it("turns request failures into a StepwiseError", async () => {
    const { provider } = scriptedProvider([]);
    provider.generateText = async () => {
      throw new ProviderRequestError(provider.id, "request failed: rate limited");
    };

    await expect(runRole(provider, echoPrompt, { topic: "x" })).rejects.toThrow(
      "The explainer model failed. fake:model: request failed: rate limited",
    );
  });

  it("lets bugs through unchanged", async () => {
    const { provider } = scriptedProvider([]);
    const bug = new TypeError("boom");
    provider.generateText = async () => {
      throw bug;
    };

    await expect(runRole(provider, echoPrompt, { topic: "x" })).rejects.toBe(bug);
  });
});

describe("providerForRole", () => {
  it("builds the provider the config assigns to the role", () => {
    const config = { ...defaultConfig(), models: { planner: { provider: "anthropic" as const, model: "claude-x" } } };
    expect(providerForRole(config, "planner", { env: { ANTHROPIC_API_KEY: "k" }, trust: TRUST_ALL_ENDPOINTS }).id).toBe(
      "anthropic:claude-x",
    );
  });

  it("explains how to configure a role that has no model", () => {
    expect(() => providerForRole(defaultConfig(), "planner", { env: {}, trust: TRUST_ALL_ENDPOINTS })).toThrow(
      /No model is set for the planner role\. Add one under "models" in \.harness\/config\.json/,
    );
  });

  it("reports a missing API key as a StepwiseError", () => {
    const config = { ...defaultConfig(), models: { planner: { provider: "openai" as const, model: "gpt-x" } } };
    expect(() => providerForRole(config, "planner", { env: {}, trust: TRUST_ALL_ENDPOINTS })).toThrow(StepwiseError);
    expect(() => providerForRole(config, "planner", { env: {}, trust: TRUST_ALL_ENDPOINTS })).toThrow(
      "OPENAI_API_KEY is not set",
    );
  });
});
