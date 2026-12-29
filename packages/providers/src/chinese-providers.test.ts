import type { ModelRef } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderConfigError } from "./errors.js";
import { contextWindowOf, createProvider, DEEPSEEK_REPLY_TOKENS, QWEN_DEFAULT_MAX_OUTPUT_TOKENS } from "./factory.js";
import { generateObject } from "./structured.js";
import { openAiTextReply, openAiToolReply, scriptedFetch } from "./testing.js";
import { QWEN_THINKING_BUDGET } from "./thinking.js";

const KEYS = {
  DEEPSEEK_API_KEY: "sk-deepseek-test",
  DASHSCOPE_API_KEY: "sk-dashscope-test",
  ALIBABA_TOKEN_PLAN_API_KEY: "sk-sp-test",
  MOONSHOT_API_KEY: "sk-moonshot-test",
  ZAI_API_KEY: "zai-test",
  MINIMAX_API_KEY: "minimax-test",
};
const AnswerSchema = z.strictObject({ answer: z.string() });
const ask = [{ role: "user", content: "What is the answer?" }] as const;

const CASES: Array<{ ref: ModelRef; url: string; key: string; jsonMode: boolean }> = [
  {
    ref: { provider: "deepseek", model: "deepseek-v4-pro" },
    url: "https://api.deepseek.com/chat/completions",
    key: "sk-deepseek-test",
    jsonMode: true,
  },
  {
    ref: { provider: "qwen", model: "qwen3.8-max" },
    url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
    key: "sk-dashscope-test",
    jsonMode: true,
  },
  {
    ref: { provider: "alibaba-token-plan", model: "qwen3.8-max" },
    url: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions",
    key: "sk-sp-test",
    jsonMode: true,
  },
  {
    ref: { provider: "kimi", model: "kimi-k3.1-pro" },
    url: "https://api.moonshot.ai/v1/chat/completions",
    key: "sk-moonshot-test",
    jsonMode: true,
  },
  {
    ref: { provider: "glm", model: "glm-5.4" },
    url: "https://api.z.ai/api/paas/v4/chat/completions",
    key: "zai-test",
    jsonMode: true,
  },
  {
    ref: { provider: "minimax", model: "MiniMax-M3" },
    url: "https://api.minimax.io/v1/chat/completions",
    key: "minimax-test",
    jsonMode: false,
  },
];

describe("createProvider: Chinese model makers", () => {
  it.each(CASES)(
    "calls $ref.provider's own API with its key and validates the reply",
    async ({ ref, url, key, jsonMode }) => {
      const { fetch, requests } = scriptedFetch([{ body: openAiTextReply('{"answer":"42"}') }]);
      const provider = createProvider(ref, { env: KEYS, fetch });

      const result = await generateObject(provider, {
        name: "answer",
        schema: AnswerSchema,
        system: "Q",
        messages: ask,
      });

      expect(result.value).toEqual({ answer: "42" });
      expect(provider.capabilities.maxContext).toBe(contextWindowOf(ref));
      expect(requests[0]?.url).toBe(url);
      expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${key}`);
      expect(requests[0]?.body).toMatchObject({ model: ref.model });
      const body = (requests[0]?.body ?? {}) as { response_format?: unknown };
      const responseFormat = body.response_format;
      if (jsonMode) expect(responseFormat).toEqual({ type: "json_object" });
      else expect(responseFormat).toBeUndefined();
    },
  );

  it.each([
    ["qwen", "https://dashscope.aliyuncs.com/compatible-mode/v1"],
    ["kimi", "https://api.moonshot.cn/v1"],
    ["glm", "https://open.bigmodel.cn/api/paas/v4"],
    ["minimax", "https://api.minimax.cn/v1"],
  ] as const)("sends %s requests to the China endpoint when baseUrl names it", async (name, baseUrl) => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
    const provider = createProvider({ provider: name, model: "m", baseUrl }, { env: KEYS, fetch });

    await provider.generateText({ system: "S", messages: [{ role: "user", content: "Hi" }] });

    expect(requests[0]?.url).toBe(`${baseUrl}/chat/completions`);
  });

  it.each(["qwen", "alibaba-token-plan"] as const)(
    "caps %s's thinking and output so a reply can't run on",
    async (name) => {
      const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }, { body: openAiTextReply("ok") }]);
      await createProvider({ provider: name, model: "qwen3.8-max" }, { env: KEYS, fetch }).generateText({
        system: "S",
        messages: [{ role: "user", content: "Hi" }],
      });
      await createProvider(
        { provider: name, model: "qwen3.8-max", maxOutputTokens: 4000 },
        { env: KEYS, fetch },
      ).generateText({
        system: "S",
        messages: [{ role: "user", content: "Hi" }],
      });

      expect(requests[0]?.body).toMatchObject({
        thinking_budget: QWEN_THINKING_BUDGET,
        max_tokens: QWEN_DEFAULT_MAX_OUTPUT_TOKENS,
      });
      expect(requests[1]?.body).toMatchObject({ thinking_budget: QWEN_THINKING_BUDGET, max_tokens: 4000 });
    },
  );

  it.each(["qwen", "alibaba-token-plan"] as const)("uses a role's own thinking budget on %s", async (name) => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
    await createProvider(
      { provider: name, model: "qwen3.8-max", thinkingBudget: 2048 },
      { env: KEYS, fetch },
    ).generateText({ system: "S", messages: [{ role: "user", content: "Hi" }] });

    expect(requests[0]?.body).toMatchObject({ thinking_budget: 2048 });
  });

  it.each(["qwen", "alibaba-token-plan"] as const)("switches %s's thinking off when the ref says so", async (name) => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
    await createProvider({ provider: name, model: "qwen3.8-max", thinking: false }, { env: KEYS, fetch }).generateText({
      system: "S",
      messages: [{ role: "user", content: "Hi" }],
    });

    expect(requests[0]?.body).toMatchObject({ enable_thinking: false });
    expect(requests[0]?.body).not.toHaveProperty("thinking_budget");
  });

  it("switches DeepSeek's thinking off when the ref says so", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
    await createProvider(
      { provider: "deepseek", model: "deepseek-v4-pro", thinking: false },
      { env: KEYS, fetch },
    ).generateText({ system: "S", messages: [{ role: "user", content: "Hi" }] });

    expect(requests[0]?.body).toMatchObject({ thinking: { type: "disabled" } });
  });

  it.each(["qwen", "alibaba-token-plan"] as const)(
    "answers without thinking when a request asks, on %s",
    async (name) => {
      const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
      await createProvider({ provider: name, model: "deepseek-v4.1-flash" }, { env: KEYS, fetch }).generateText({
        system: "S",
        messages: [{ role: "user", content: "Hi" }],
        thinking: false,
      });

      expect(requests[0]?.body).toMatchObject({ enable_thinking: false });
      expect(requests[0]?.body).not.toHaveProperty("thinking_budget");
    },
  );

  it("answers without thinking when a request asks, on DeepSeek", async () => {
    const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
    await createProvider({ provider: "deepseek", model: "deepseek-v4-pro" }, { env: KEYS, fetch }).generateText({
      system: "S",
      messages: [{ role: "user", content: "Hi" }],
      thinking: false,
    });

    expect(requests[0]?.body).toMatchObject({ thinking: { type: "disabled" } });
  });

  it("keeps Qwen's default thinking budget at 8k tokens, half the 16k that let replies second-guess for minutes", () => {
    expect(QWEN_THINKING_BUDGET).toBe(8_192);
  });

  describe("a DeepSeek model, which ignores the thinking budget", () => {
    const tokenPlan = { provider: "alibaba-token-plan", model: "deepseek-v4.1-flash-1214" } as const;
    const thinkingReply = (chars: number) => ({ body: openAiToolReply([], "wait ".repeat(chars / 5)) });
    const request = { system: "S", messages: [{ role: "user" as const, content: "Hi" }] };
    const editFile = { name: "edit_file", description: "Edits a file.", input: z.strictObject({ path: z.string() }) };

    it.each([tokenPlan, { provider: "deepseek", model: "deepseek-v4-pro" } as const])(
      "is stopped at the limit and answers from what it thought so far: $provider",
      async (ref) => {
        const { fetch, requests } = scriptedFetch([thinkingReply(60_000), { body: openAiTextReply("done") }]);
        const reply = await createProvider(ref, { env: KEYS, fetch }).generateText(request);

        expect(reply.text).toBe("done");
        expect(requests).toHaveLength(2);
        const retry = requests[1]?.body as { messages: Array<{ content: unknown }> };
        expect(retry).toMatchObject(
          ref.provider === "deepseek" ? { thinking: { type: "disabled" } } : { enable_thinking: false },
        );
        const asked = JSON.stringify(retry.messages.at(-1)?.content);
        expect(asked).toMatch(/Hi\\n\\nYou have already thought about this.*wait wait/);
        // The thinking of the stopped call is counted, though the API never reported it.
        expect(reply.usage.outputTokens).toBeGreaterThan(QWEN_THINKING_BUDGET);
        expect(reply.stopped?.inputTokens).toBeGreaterThan(0);
        expect(reply.stopped?.outputTokens).toBeGreaterThan(QWEN_THINKING_BUDGET);
      },
    );

    it("may think longer about a long prompt, which costs more to send again, up to a point", async () => {
      const calls = async (promptChars: number, thoughtChars: number, ref: ModelRef = tokenPlan) => {
        const { fetch, requests } = scriptedFetch([thinkingReply(thoughtChars), { body: openAiTextReply("done") }]);
        const messages = [{ role: "user" as const, content: "x".repeat(promptChars) }];
        await createProvider(ref, { env: KEYS, fetch }).generateText({ system: "S", messages });
        return requests.length;
      };
      // 60,000 characters are about 16,700 tokens of thought; 300,000 about 83,000 of prompt.
      expect(await calls(100, 60_000)).toBe(2);
      expect(await calls(300_000, 60_000)).toBe(1);
      expect(await calls(3_000_000, 100_000)).toBe(2);
      // A budget set by hand is kept to.
      expect(await calls(300_000, 60_000, { ...tokenPlan, thinkingBudget: QWEN_THINKING_BUDGET })).toBe(2);
    });

    it("isn't stopped while it keeps to the limit", async () => {
      const { fetch, requests } = scriptedFetch([thinkingReply(QWEN_THINKING_BUDGET * 3)]);
      await createProvider(tokenPlan, { env: KEYS, fetch }).generateText(request);
      expect(requests).toHaveLength(1);
    });

    it("keeps its thoughts with the tools it then calls, so it doesn't think them again next turn", async () => {
      const call = { id: "c1", name: "edit_file", input: { path: "a.ts" } };
      const { fetch, requests } = scriptedFetch([
        thinkingReply(60_000),
        { body: openAiToolReply([call]) },
        { body: openAiTextReply("ok") },
      ]);
      const provider = createProvider(tokenPlan, { env: KEYS, fetch });
      const { toolCalls = [], turn } = await provider.generateText({ ...request, tools: [editFile] });
      expect(toolCalls).toMatchObject([call]);
      await provider.generateText({
        ...request,
        tools: [editFile],
        messages: [
          ...request.messages,
          { role: "assistant", content: "", toolCalls, turn },
          { role: "user", content: "", toolResults: [{ id: "c1", name: "edit_file", output: "Done" }] },
        ],
      });

      const { messages = [] } = (requests[2]?.body ?? {}) as { messages?: Array<Record<string, unknown>> };
      expect(messages.find((m) => m.role === "assistant")).toMatchObject({
        reasoning_content: expect.stringContaining("wait wait"),
        tool_calls: [{ id: "c1" }],
      });
    });

    it("gets its effort in its own terms, and room for its thinking in the output limit", async () => {
      const bodyFor = async (ref: ModelRef, thinking?: false, effort?: "low") => {
        const { fetch, requests } = scriptedFetch([{ body: openAiTextReply("ok") }]);
        await createProvider(ref, { env: KEYS, fetch }).generateText({
          ...request,
          ...(thinking === false && { thinking }),
          ...(effort && { effort }),
        });
        return requests[0]?.body as Record<string, unknown>;
      };
      expect((await bodyFor(tokenPlan)).max_tokens).toBeGreaterThan(DEEPSEEK_REPLY_TOKENS);
      expect(await bodyFor(tokenPlan)).not.toHaveProperty("reasoning_effort");
      expect(await bodyFor({ ...tokenPlan, effort: "low" })).toMatchObject({ reasoning_effort: "low" });
      expect(await bodyFor({ ...tokenPlan, effort: "low" }, false)).not.toHaveProperty("reasoning_effort");
      expect(await bodyFor({ ...tokenPlan, effort: "max" })).toMatchObject({ reasoning_effort: "max" });
      // A request may ask for less, unless the user chose the effort.
      expect(await bodyFor(tokenPlan, undefined, "low")).toMatchObject({ reasoning_effort: "low" });
      expect(await bodyFor({ ...tokenPlan, effort: "max" }, undefined, "low")).toMatchObject({
        reasoning_effort: "max",
      });
      // This one has no low effort, and Qwen goes by its thinking budget.
      expect(await bodyFor({ ...tokenPlan, model: "deepseek-v4-pro", effort: "low" })).not.toHaveProperty(
        "reasoning_effort",
      );
      expect(await bodyFor({ ...tokenPlan, model: "qwen3.8-max", effort: "high" })).not.toHaveProperty(
        "reasoning_effort",
      );
    });
  });

  it("sends DeepSeek's rejected reply back with its reasoning field when it retries", async () => {
    const { fetch, requests } = scriptedFetch([
      { body: openAiTextReply("not json") },
      { body: openAiTextReply('{"answer":"42"}') },
    ]);
    const provider = createProvider({ provider: "deepseek", model: "deepseek-v4-pro" }, { env: KEYS, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result).toMatchObject({ value: { answer: "42" }, attempts: 2 });
    // DeepSeek's thinking models refuse an assistant turn without reasoning_content.
    expect(requests[1]?.body).toMatchObject({
      messages: expect.arrayContaining([{ role: "assistant", content: "not json", reasoning_content: "" }]),
    });
  });

  it("streams DeepSeek's reasoning to onReasoning and keeps it out of the reply", async () => {
    const body = openAiTextReply('{"answer":"42"}') as { choices: Array<{ message: Record<string, unknown> }> };
    const message = body.choices[0]?.message;
    if (message) message.reasoning_content = "The user wants the answer.";
    const { fetch } = scriptedFetch([{ body }]);
    const provider = createProvider({ provider: "deepseek", model: "deepseek-v4-pro" }, { env: KEYS, fetch });
    const reasoning: string[] = [];

    const result = await generateObject(provider, {
      name: "answer",
      schema: AnswerSchema,
      system: "Q",
      messages: ask,
      onReasoning: (delta) => reasoning.push(delta),
    });

    expect(result.value).toEqual({ answer: "42" });
    expect(reasoning.join("")).toBe("The user wants the answer.");
  });

  it("streams the reply text to onText as well as returning it", async () => {
    const { fetch } = scriptedFetch([{ body: openAiTextReply('{"answer":"42"}') }]);
    const provider = createProvider({ provider: "deepseek", model: "deepseek-v4-pro" }, { env: KEYS, fetch });
    const text: string[] = [];

    const response = await provider.generateText({ system: "Q", messages: ask, onText: (delta) => text.push(delta) });

    expect(response.text).toBe('{"answer":"42"}');
    expect(text.join("")).toBe('{"answer":"42"}');
  });

  it("reads MiniMax's JSON after the thinking it puts in the reply", async () => {
    const reply = '<think>The user wants {"answer"} as JSON.</think>\n{"answer":"42"}';
    const { fetch } = scriptedFetch([{ body: openAiTextReply(reply) }]);
    const provider = createProvider({ provider: "minimax", model: "MiniMax-M2.7" }, { env: KEYS, fetch });

    const result = await generateObject(provider, { name: "answer", schema: AnswerSchema, system: "Q", messages: ask });

    expect(result).toMatchObject({ value: { answer: "42" }, attempts: 1 });
  });

  it("names the provider's key variable when it isn't set", () => {
    expect(() => createProvider({ provider: "kimi", model: "kimi-k3.1-pro" }, { env: {} })).toThrow(
      new ProviderConfigError(
        'kimi needs an API key, but MOONSHOT_API_KEY is not set. Save it with "larkcode keys set MOONSHOT_API_KEY" ' +
          "(or under API keys… in the desktop app), set it in the environment, or name another variable with " +
          "apiKeyEnv in the project's config.json.",
      ),
    );
  });
});

describe("contextWindowOf", () => {
  it.each([
    ["deepseek-v4.1-flash-1214", 1_000_000],
    ["deepseek-v4-pro", 1_000_000],
    ["qwen3.8-max", 1_000_000],
    ["qwen-plus-latest", 1_000_000],
    ["glm-5.3", 1_000_000],
    ["qwen-plus-character", 128_000],
    ["qwen3.5-27b", 128_000],
    ["MiniMax-M2.5", 128_000],
  ])("knows %s on Model Studio has %i tokens", (model, tokens) => {
    expect(contextWindowOf({ provider: "alibaba-token-plan", model })).toBe(tokens);
  });

  it("goes by a size set by hand first", () => {
    const ref = { provider: "alibaba-token-plan", model: "deepseek-v4.1-flash", maxContext: 64_000 } as const;
    expect(contextWindowOf(ref)).toBe(64_000);
  });
});
