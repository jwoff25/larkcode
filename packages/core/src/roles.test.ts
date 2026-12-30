import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { defaultConfig } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TRUST_ALL_ENDPOINTS } from "./endpoint-trust.js";
import { LarkCodeError } from "./errors.js";
import {
  DECISIVE_THINKING_RULE,
  providerForRole,
  type RolePrompt,
  runRole,
  withImages,
  withRoleThinking,
} from "./roles.js";

const echoPrompt: RolePrompt<{ topic: string }, { summary: string }> = {
  role: "explainer",
  name: "summary",
  system: "Summarise the topic.",
  schema: z.strictObject({ summary: z.string() }),
  render: ({ topic }) => [{ role: "user", content: `Topic: ${topic}` }],
};

describe("runRole", () => {
  it("lets the model correct the parts of a long earlier answer that are wrong", async () => {
    const earlier = { title: "Wrong", body: "x".repeat(3_000) };
    const prompt: RolePrompt<{ previous: typeof earlier }, typeof earlier> = {
      role: "planner",
      name: "note",
      system: "Write a note.",
      schema: z.strictObject({ title: z.string(), body: z.string() }),
      draftOf: ({ previous }) => previous,
      render: () => [{ role: "user", content: "The title is wrong. Correct it." }],
    };
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ changes: [{ path: "/title", action: "set", value: '"Right"' }] }),
    ]);

    const { value } = await runRole(provider, prompt, { previous: earlier });

    expect(value).toEqual({ ...earlier, title: "Right" });
    expect(requests).toHaveLength(1);
  });

  it("limits how long an explanation may get, but not the replies that carry code or plans", async () => {
    const { provider, requests } = scriptedProvider(['{"summary":"A."}', '{"summary":"B."}']);
    await runRole(provider, echoPrompt, { topic: "parsers" });
    await runRole(provider, { ...echoPrompt, role: "chunker" }, { topic: "parsers" });
    expect(requests.map(({ maxReplyTokens }) => maxReplyTokens)).toEqual([32_000, undefined]);
  });

  it("renders the input, validates the output and returns it", async () => {
    const { provider, requests } = scriptedProvider(['{"summary":"Short."}']);

    const result = await runRole(provider, echoPrompt, { topic: "parsers" });

    expect(result.value).toEqual({ summary: "Short." });
    expect(requests[0]?.messages).toEqual([
      {
        role: "user",
        content: expect.stringMatching(/^Topic: parsers\n\nRespond with a single JSON value/),
        stablePrefixLength: 14,
      },
    ]);
    expect(requests[0]?.system).toContain("Summarise the topic.");
  });

  it("asks every role to decide once rather than reason in circles", async () => {
    const { provider, requests } = scriptedProvider(['{"summary":"Short."}']);

    await runRole(provider, echoPrompt, { topic: "parsers" });

    expect(requests[0]?.system).toMatch(/^Summarise the topic\.\n\nThink efficiently\./);
    expect(requests[0]?.system).toContain(DECISIVE_THINKING_RULE);
  });

  it("turns exhausted retries into a LarkCodeError naming the role", async () => {
    const { provider } = scriptedProvider(["no", "still no"]);

    const error = await runRole(provider, echoPrompt, { topic: "x" }, { maxAttempts: 2 }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LarkCodeError);
    expect(String(error)).toContain("The explainer model failed. fake:model gave no valid output after 2 attempt(s)");
  });

  it("turns request failures into a LarkCodeError", async () => {
    const { provider } = scriptedProvider([]);
    provider.generateText = async () => {
      throw new ProviderRequestError(provider.id, "request failed: rate limited");
    };

    await expect(runRole(provider, echoPrompt, { topic: "x" })).rejects.toThrow(
      "The explainer model failed. fake:model: request failed: rate limited",
    );
  });

  it("sends attached images with the last user message, and says what to do when the model rejects them", async () => {
    const { provider, requests } = scriptedProvider(['{"summary":"A chart."}']);
    const image = { mediaType: "image/png", data: "iVBORw0KGgo=" };

    await runRole(provider, echoPrompt, { topic: "this" }, { images: [image] });

    expect(requests[0]?.messages).toEqual([
      { role: "user", content: expect.stringMatching(/^Topic: this\n\n/), stablePrefixLength: 11, images: [image] },
    ]);
    provider.generateText = async () => {
      throw new ProviderRequestError(provider.id, "request failed: image input is not supported");
    };
    await expect(runRole(provider, echoPrompt, { topic: "x" }, { images: [image] })).rejects.toThrow(
      "image input is not supported The message had images attached: if this model can't read images, choose one " +
        "that can for the explainer role in Settings, or send the message without them.",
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

describe("withImages", () => {
  const image = { mediaType: "image/png", data: "iVBORw0KGgo=" };

  it("adds the images to the last user message only", () => {
    const messages = [
      { role: "user" as const, content: "first" },
      { role: "assistant" as const, content: "reply" },
      { role: "user" as const, content: "second" },
    ];

    expect(withImages(messages, [image])).toEqual([messages[0], messages[1], { ...messages[2], images: [image] }]);
    expect(withImages(messages, [])).toEqual(messages);
  });

  it("refuses a prompt with no user message to carry them", () => {
    expect(() => withImages([{ role: "assistant", content: "hi" }], [image])).toThrow(/no user message/);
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
      /No model is set for the planner role\. Run "larkcode models anthropic"/,
    );
  });

  it("reports a missing API key as a LarkCodeError", () => {
    const config = { ...defaultConfig(), models: { planner: { provider: "openai" as const, model: "gpt-x" } } };
    expect(() => providerForRole(config, "planner", { env: {}, trust: TRUST_ALL_ENDPOINTS })).toThrow(LarkCodeError);
    expect(() => providerForRole(config, "planner", { env: {}, trust: TRUST_ALL_ENDPOINTS })).toThrow(
      "OPENAI_API_KEY is not set",
    );
  });
});

describe("withRoleThinking", () => {
  const qwen = { provider: "qwen", model: "qwen3.8-max" } as const;
  const deepseek = { provider: "deepseek", model: "deepseek-v4-pro" } as const;

  it("switches thinking off for the explainer and quizmaster where it can be", () => {
    expect(withRoleThinking(qwen, "explainer")).toEqual({ ...qwen, thinking: false });
    expect(withRoleThinking(deepseek, "quizmaster")).toEqual({ ...deepseek, thinking: false });
    for (const provider of ["kimi", "glm", "minimax", "ollama"] as const) {
      expect(withRoleThinking({ provider, model: "m" }, "explainer")).toEqual({
        provider,
        model: "m",
        thinking: false,
      });
    }
  });

  it("leaves the other roles, other providers and an explicit choice alone", () => {
    expect(withRoleThinking(qwen, "chunker")).toEqual(qwen);
    expect(withRoleThinking({ provider: "anthropic", model: "m" }, "explainer")).toEqual({
      provider: "anthropic",
      model: "m",
    });
    const claude = { provider: "openai-compatible", model: "anthropic/claude-x", baseUrl: "https://a.b/v1" } as const;
    expect(withRoleThinking(claude, "explainer")).toEqual(claude);
    const kimi = { provider: "kimi", model: "m", effort: "high" } as const;
    expect(withRoleThinking(kimi, "explainer")).toEqual(kimi);
    expect(withRoleThinking({ ...qwen, thinking: true }, "explainer")).toEqual({ ...qwen, thinking: true });
    expect(withRoleThinking({ ...qwen, thinkingBudget: 2048 }, "explainer")).toEqual({ ...qwen, thinkingBudget: 2048 });
  });
});
