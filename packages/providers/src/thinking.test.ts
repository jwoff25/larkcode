import type { ModelRef } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { createProvider } from "./factory.js";
import { InlineThoughts } from "./inline-thoughts.js";
import { openAiTextReply, openAiToolReply, scriptedFetch } from "./testing.js";
import { isSelfPaced, thinkingLimitOf } from "./thinking.js";

const env = { MOONSHOT_API_KEY: "k", ZAI_API_KEY: "k", MINIMAX_API_KEY: "k", DASHSCOPE_API_KEY: "k" };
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
    const limit = (ref: ModelRef, window = maxContext) => thinkingLimitOf(ref, window)?.(2_000) ?? 0;
    const kimi = { provider: "kimi", model: "kimi-k3.1-pro" } as const;
    expect(limit(kimi)).toBeGreaterThan(20_000);
    expect(limit({ ...kimi, effort: "low" })).toBeLessThan(3_000);
    expect(limit({ provider: "ollama", model: "qwen3" }, 8_192)).toBe(2_064);
    expect(limit({ provider: "ollama", model: "qwen3" }, 2_048)).toBe(1_000);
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
