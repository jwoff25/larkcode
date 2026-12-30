import type { ModelRef } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createProvider } from "./factory.js";
import { InlineThoughts } from "./inline-thoughts.js";
import { generateObject } from "./structured.js";
import { openAiTextReply, openAiToolReply, scriptedFetch } from "./testing.js";
import { isSelfPaced, thinkingLimitOf } from "./thinking.js";

const env = {
  MOONSHOT_API_KEY: "k",
  DEEPSEEK_API_KEY: "k",
  ZAI_API_KEY: "k",
  MINIMAX_API_KEY: "k",
  DASHSCOPE_API_KEY: "k",
};
const request = { system: "S", messages: [{ role: "user" as const, content: "Hi" }] };
/** A window with room for the longest thinking. */
const maxContext = 1_000_000;
const server = { provider: "openai-compatible", baseUrl: "https://llm.example.com/v1", maxContext } as const;
const refused = { status: 400, body: { error: { message: "unsupported reasoning_effort" } } };
const thinking = (chars: number) => ({ body: openAiToolReply([], "wait ".repeat(chars / 5)) });
const done = { body: openAiTextReply("done") };

function connect(ref: ModelRef, replies: Parameters<typeof scriptedFetch>[0]) {
  const { fetch, requests } = scriptedFetch(replies);
  const provider = createProvider(ref, { env, fetch });
  return { provider, bodies: () => requests.map(({ body }) => body as Record<string, unknown>) };
}

describe("the thinking limit", () => {
  const off = { thinking: { type: "disabled" } };
  const low = { reasoning_effort: "low" };
  const CASES: Array<[ModelRef, Record<string, unknown>]> = [
    [{ provider: "kimi", model: "kimi-k3.1-pro" }, low],
    [{ provider: "kimi", model: "kimi-k2.6" }, off],
    [{ provider: "glm", model: "glm-5.4" }, low],
    [{ provider: "glm", model: "glm-5.2" }, off],
    [{ provider: "glm", model: "glm-4.7" }, off],
    [{ provider: "minimax", model: "MiniMax-M4" }, low],
    [{ provider: "minimax", model: "MiniMax-M3" }, off],
    [{ provider: "ollama", model: "qwen3", maxContext }, { reasoning_effort: "none" }],
    [{ ...server, model: "some-model" }, { reasoning_effort: "none" }],
    [{ ...server, baseUrl: "https://openrouter.ai/api/v1", model: "z/z" }, { reasoning: { effort: "none" } }],
  ];

  it.each(CASES)(
    "stops a model that keeps thinking, and has it answer with as little as it can: %o",
    async (ref, set) => {
      const { provider, bodies } = connect(ref, [thinking(200_000), done]);
      const reply = await provider.generateText(request);

      expect(reply.text).toBe("done");
      expect(reply.stopped?.outputTokens).toBeGreaterThan(0);
      const [first, second] = bodies();
      for (const key of ["thinking", "reasoning_effort", "reasoning"]) expect(first).not.toHaveProperty(key);
      expect(second).toMatchObject(set);
      expect(JSON.stringify(second?.messages)).toContain("You have already thought about this");
    },
  );

  it("tells a model whose prompt is cached to decide in the last tool result, with its thinking off", async () => {
    const ref = { provider: "glm", model: "glm-5.2" } as const;
    const tools = [{ name: "search", description: "Searches.", input: z.strictObject({}) }];
    const toolCalls = [{ id: "c1", name: "search", input: {} }];
    const asked = await connect(ref, [{ body: openAiToolReply(toolCalls) }]).provider.generateText({
      ...request,
      tools,
    });
    const messages = [
      ...request.messages,
      { role: "assistant" as const, content: "", turn: asked.turn },
      { role: "user" as const, content: "", toolResults: [{ id: "c1", name: "search", output: "found" }] },
    ];
    const cached = { system: "S", messages, tools, keepsCache: true };

    const once = connect(ref, [thinking(200_000), done]);
    const reply = await once.provider.generateText(cached);
    const [first, second] = once.bodies() as Array<{ messages: Array<{ role: string; content: string }> }>;
    expect(once.bodies()).toHaveLength(2);
    expect(reply.text).toBe("done");
    expect(second).toMatchObject(off);
    // The same conversation but for the end of the last tool result.
    expect(second?.messages.slice(0, -1)).toEqual(first?.messages.slice(0, -1));
    expect(second?.messages.at(-1)).toMatchObject({ role: "tool" });
    expect(second?.messages.at(-1)?.content).toMatch(/^found\n\nYou have already thought about this/);
  });

  it("asks a model without any thinking setting again as it is, once", async () => {
    const { provider, bodies } = connect({ provider: "kimi", model: "kimi-k2.7-code" }, [
      thinking(200_000),
      thinking(200_000),
    ]);
    await provider.generateText(request);
    expect(bodies()).toHaveLength(2);
    expect(bodies()[1]).not.toHaveProperty("thinking");
    expect(bodies()[1]).not.toHaveProperty("reasoning_effort");
  });

  it("leaves models that pace themselves alone, wherever they are served", async () => {
    for (const model of ["anthropic/claude-opus-5.6", "openai/gpt-6.2", "google/gemini-4-pro", "o5"]) {
      const { provider, bodies } = connect({ ...server, model }, [thinking(200_000)]);
      await provider.generateText(request);
      expect(bodies()).toHaveLength(1);
      expect(provider.capabilities.thinksFreely).toBe(true);
    }
    expect(isSelfPaced({ provider: "openai-compatible", model: "openai/gpt-oss-120b" })).toBe(false);
    expect(isSelfPaced({ provider: "openai-compatible", model: "olmo-3" })).toBe(false);
  });

  it("gives models that think deeply by default longer, and stops sooner in a small window", () => {
    const limit = (ref: ModelRef, window = maxContext) => thinkingLimitOf(ref, window)?.(2_000, false) ?? 0;
    const kimi = { provider: "kimi", model: "kimi-k3.1-pro" } as const;
    expect(limit(kimi)).toBeGreaterThan(20_000);
    expect(limit({ provider: "ollama", model: "qwen3" }, 8_192)).toBe(2_064);
    expect(limit({ provider: "ollama", model: "qwen3" }, 2_048)).toBe(1_000);
  });

  it("lets a model whose prompt is cached think for most of its budget, whatever the prompt", () => {
    const limit = thinkingLimitOf({ provider: "qwen", model: "qwen4-max" }, maxContext);
    expect(limit?.(2_000, true)).toBe(6_144);
    expect(limit?.(80_000, true)).toBe(6_144);
    expect(limit?.(80_000, false)).toBeGreaterThan(15_000);
  });

  it("doesn't break off a model whose API was asked for little thinking, except when it goes on and on", () => {
    const limit = (ref: ModelRef) => thinkingLimitOf({ ...ref, effort: "low" }, maxContext)?.(80_000, true);
    expect(limit({ provider: "kimi", model: "kimi-k3.1-pro" })).toBe(10_240);
    expect(limit({ provider: "alibaba-token-plan", model: "deepseek-v4.1-flash" })).toBe(10_240);
    // Told a number of tokens, not an effort.
    expect(limit({ provider: "qwen", model: "qwen4-max" })).toBe(1_536);
  });

  it("stops a request that asked for less sooner, unless the user chose the effort", async () => {
    const kimi: ModelRef = { provider: "kimi", model: "kimi-k3.1-pro" };
    const thinking = { body: openAiTextReply(`<think>${"wait ".repeat(4_000)}</think>\ndone`) };
    const asked = { ...request, effort: "low" as const, maxThinkingTokens: 1_000 };
    const byDefault = connect(kimi, [thinking, done]);
    await byDefault.provider.generateText(asked);
    expect(byDefault.bodies()).toHaveLength(2);
    expect(byDefault.bodies()[1]).toMatchObject({ max_completion_tokens: 11_000 });
    const chosen = connect({ ...kimi, effort: "high" }, [thinking, done]);
    await chosen.provider.generateText(asked);
    expect(chosen.bodies()).toHaveLength(1);
  });

  it("stops a model that drafts the code of its reply in its thoughts, when asked to, unless the user set its thinking", async () => {
    const deepseek: ModelRef = { provider: "deepseek", model: "deepseek-v4.1-flash" };
    const drafting = { body: openAiToolReply([], `First the parser.\n${"  const next = read(source);\n".repeat(60)}`) };
    const drafts = { ...request, maxDraftLines: 20 };
    const asked = connect(deepseek, [drafting, done]);
    expect((await asked.provider.generateText(drafts)).stopped).toBeDefined();
    expect(asked.bodies()).toHaveLength(2);
    expect(asked.bodies()[1]).toMatchObject(off);
    const retold = JSON.stringify(asked.bodies()[1]?.messages);
    expect(retold).toContain("First the parser.");
    expect(retold).toContain("name, in a line or two, the unusual inputs");

    const others: [ModelRef, typeof request][] = [
      [deepseek, request],
      [{ ...deepseek, effort: "high" }, drafts],
      [{ ...server, model: "openai/gpt-6.2" }, drafts],
    ];
    for (const [ref, sent] of others) {
      const { provider, bodies } = connect(ref, [drafting, done]);
      await provider.generateText(sent);
      expect(bodies()).toHaveLength(1);
    }
  });

  it("counts thinking a server puts in the reply itself", async () => {
    const text = `<think>${"wait ".repeat(40_000)}</think>\nlate`;
    const { provider, bodies } = connect({ ...server, model: "local" }, [{ body: openAiTextReply(text) }, done]);
    const seen: string[] = [];
    const reply = await provider.generateText({ ...request, onText: (delta) => seen.push(delta) });
    expect(reply.text).toBe("done");
    expect(seen.join("")).toBe("done");
    expect(JSON.stringify(bodies()[1]?.messages)).not.toContain("<think>");
  });
});

describe("asking for as little thinking as possible", () => {
  it("tries the next setting when a server refuses one, and remembers what worked", async () => {
    const { provider, bodies } = connect({ ...server, model: "m", thinking: false }, [refused, refused, done, done]);
    await provider.generateText(request);
    await provider.generateText(request);
    expect(bodies().map((body) => body.reasoning_effort)).toEqual(["none", "low", undefined, undefined]);
  });

  it("doesn't try again when the key is refused", async () => {
    const { provider, bodies } = connect({ ...server, model: "m", thinking: false }, [{ ...refused, status: 401 }]);
    await expect(provider.generateText(request)).rejects.toThrow();
    expect(bodies()).toHaveLength(1);
  });

  it("works for another maker's model on Model Studio that can't stop thinking", async () => {
    const { provider, bodies } = connect({ provider: "qwen", model: "glm-5.4", thinking: false }, [refused, done]);
    expect((await provider.generateText(request)).text).toBe("done");
    expect(bodies()[0]).toMatchObject({ enable_thinking: false });
    expect(bodies()[1]).not.toHaveProperty("enable_thinking");
  });
});

describe("InlineThoughts", () => {
  const split = (...pieces: string[]) => {
    const inline = new InlineThoughts();
    const parts = pieces.map((piece) => inline.push(piece));
    return { thought: parts.map((p) => p.thought).join(""), text: parts.map((p) => p.text).join("") };
  };

  it("tells thinking from answer, however the tags are split up", () => {
    const expected = { thought: "a < b", text: "\nanswer <think>" };
    expect(split("<think>a < b</think>\nanswer <think>")).toEqual(expected);
    expect(split(..."<think>a < b</think>\nanswer <think>")).toEqual(expected);
  });

  it("leaves a reply without tags as it is", () => {
    expect(split("\n", "<div>", "x")).toEqual({ thought: "", text: "\n<div>x" });
  });
});

describe("the reply limit", () => {
  it("stops a reply that never comes to an end, and has the model answer again without thinking", async () => {
    const runaway = { body: openAiTextReply(`{"a": "${"again and ".repeat(2_000)}`) };
    const { provider, bodies } = connect({ provider: "deepseek", model: "deepseek-v4.1-flash" }, [
      runaway,
      { body: openAiTextReply('{"a": "b"}') },
    ]);
    const schema = z.strictObject({ a: z.string() });

    const reply = await generateObject(provider, { ...request, name: "note", schema, maxReplyTokens: 1_000 });

    expect(reply).toMatchObject({ value: { a: "b" }, attempts: 2 });
    expect(bodies()[1]).toMatchObject({ thinking: { type: "disabled" } });
    expect(bodies()[0]).not.toHaveProperty("maxReplyTokens");
  });
});
