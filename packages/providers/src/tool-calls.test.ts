import type { ModelRef, ProviderKind } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderRequestError } from "./errors.js";
import { createProvider } from "./factory.js";
import {
  anthropicTextReply,
  anthropicToolReply,
  geminiTextReply,
  geminiToolReply,
  openAiTextReply,
  openAiToolReply,
  type ReplyToolCall,
  scriptedFetch,
} from "./testing.js";
import { QWEN_THINKING_BUDGET } from "./thinking.js";
import type { Message, ToolDefinition } from "./types.js";

const READ_FILE: ToolDefinition = {
  name: "read_file",
  description: "Reads a file.",
  input: z.strictObject({ path: z.string() }),
};
const QUESTION: Message = { role: "user", content: "What is in a.ts?" };
const CALL: ReplyToolCall = { id: "call_1", name: "read_file", input: { path: "a.ts" } };

const env = Object.fromEntries(
  ["ANTHROPIC", "OPENAI", "DEEPSEEK", "DASHSCOPE", "ALIBABA_TOKEN_PLAN", "MOONSHOT", "ZAI", "MINIMAX"]
    .map((name) => [`${name}_API_KEY`, "key"])
    .concat([["GOOGLE_GENERATIVE_AI_API_KEY", "key"]]),
);

function providerFor(ref: ModelRef, responses: Parameters<typeof scriptedFetch>[0]) {
  const { fetch, requests } = scriptedFetch(responses);
  return { provider: createProvider(ref, { env, fetch }), requests };
}

/** Asks with a tool, answers its call, and returns both requests' bodies and the first response. */
async function roundTrip(ref: ModelRef, toolReply: unknown, textReply: unknown) {
  const { provider, requests } = providerFor(ref, [{ body: toolReply }, { body: textReply }]);
  const first = await provider.generateText({ system: "s", messages: [QUESTION], tools: [READ_FILE] });
  const [call] = first.toolCalls ?? [];
  if (!call) throw new Error("expected a tool call");
  // As the resume journal does: what comes back must survive being saved.
  const turn: unknown = JSON.parse(JSON.stringify(first.turn));
  const second = await provider.generateText({
    system: "s",
    messages: [
      QUESTION,
      { role: "assistant", content: first.text, toolCalls: first.toolCalls, turn },
      { role: "user", content: "", toolResults: [{ id: call.id, name: call.name, output: "export {};" }] },
    ],
    tools: [READ_FILE],
  });
  return { first, second, bodies: requests.map((request) => request.body as Record<string, unknown>) };
}

function messagesOf(body: Record<string, unknown> | undefined): Array<Record<string, unknown>> {
  return body?.messages as Array<Record<string, unknown>>;
}

const OPENAI_STYLE: ModelRef[] = [
  { provider: "openai", model: "gpt-5" },
  { provider: "deepseek", model: "deepseek-v4-pro" },
  { provider: "qwen", model: "qwen3.8-max" },
  { provider: "alibaba-token-plan", model: "qwen3.8-max" },
  { provider: "kimi", model: "kimi-k3.1-pro" },
  { provider: "glm", model: "glm-5.4" },
  { provider: "minimax", model: "MiniMax-M3" },
  { provider: "ollama", model: "llama4" },
  { provider: "openai-compatible", model: "local", baseUrl: "http://localhost:1234/v1" },
];

describe("tool calls", () => {
  it.each(OPENAI_STYLE)("go out and come back in the OpenAI format on $provider", async (ref) => {
    const { first, second, bodies } = await roundTrip(ref, openAiToolReply([CALL], "hm"), openAiTextReply("Nothing."));

    expect(first.toolCalls).toEqual([CALL]);
    expect(first.finishReason).toBe("tool-calls");
    expect(second.text).toBe("Nothing.");
    expect(second.toolCalls).toBeUndefined();
    expect(bodies[0]?.tools).toMatchObject([
      { type: "function", function: { name: "read_file", parameters: { properties: { path: { type: "string" } } } } },
    ]);
    const messages = bodies[1]?.messages as Array<Record<string, unknown>>;
    expect(messages.slice(-2)).toMatchObject([
      {
        role: "assistant",
        tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: '{"path":"a.ts"}' } }],
      },
      { role: "tool", tool_call_id: "call_1", content: "export {};" },
    ]);
  });

  it("send DeepSeek its reasoning back with the calls, which its API demands", async () => {
    const { bodies } = await roundTrip(
      { provider: "deepseek", model: "deepseek-v4-pro" },
      openAiToolReply([CALL], "I should look."),
      openAiTextReply("ok"),
    );
    expect(messagesOf(bodies[1]).at(-2)).toMatchObject({ reasoning_content: "I should look." });
  });

  it("go out and come back in Anthropic's format, with the results in the prompt cache", async () => {
    const { first, bodies } = await roundTrip(
      { provider: "anthropic", model: "claude-sonnet-5-5" },
      anthropicToolReply([CALL]),
      anthropicTextReply("Nothing."),
    );
    expect(first.toolCalls).toEqual([CALL]);
    expect(bodies[0]?.tools).toMatchObject([{ name: "read_file", input_schema: { type: "object" } }]);
    const messages = bodies[1]?.messages as Array<{ role: string; content: unknown[] }>;
    expect(messages.slice(-2)).toMatchObject([
      { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "read_file", input: { path: "a.ts" } }] },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "call_1", cache_control: { type: "ephemeral" } }],
      },
    ]);
  });

  it("go out and come back in Gemini's format, with the thought signature it needs", async () => {
    const { first, bodies } = await roundTrip(
      { provider: "google", model: "gemini-3-pro" },
      geminiToolReply([CALL], "signed"),
      geminiTextReply("Nothing."),
    );
    expect(first.toolCalls).toMatchObject([{ name: "read_file", input: { path: "a.ts" } }]);
    const contents = bodies[1]?.contents as Array<{ role: string; parts: unknown[] }>;
    expect(contents.slice(-2)).toMatchObject([
      { role: "model", parts: [{ functionCall: { name: "read_file" }, thoughtSignature: "signed" }] },
      { role: "user", parts: [{ functionResponse: { name: "read_file" } }] },
    ]);
  });

  it("say what is wrong with a call to a tool that doesn't exist, and leave the answer to the caller", async () => {
    const { first, bodies } = await roundTrip(
      { provider: "openai", model: "gpt-5" },
      openAiToolReply([{ ...CALL, name: "open_file" }]),
      openAiTextReply("ok"),
    );
    expect(first.toolCalls).toMatchObject([{ name: "open_file", problem: expect.stringContaining("open_file") }]);
    const results = messagesOf(bodies[1]).filter((message) => message.role === "tool");
    expect(results).toHaveLength(1);
  });

  it.each([
    [400, true],
    [404, true],
    [401, false],
  ])("an HTTP %i answer counts as refused: %s", async (status, isRefused) => {
    const { provider } = providerFor({ provider: "ollama", model: "tiny" }, [
      { status, body: { error: { message: "tiny does not support tools" } } },
    ]);
    const err = await provider.generateText({ system: "s", messages: [QUESTION], tools: [READ_FILE] }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderRequestError);
    expect(err.isRefused).toBe(isRefused);
  });
});

describe("thinking effort", () => {
  const bodyFor = async (ref: ModelRef, reply: unknown, thinking?: false) => {
    const { provider, requests } = providerFor(ref, [{ body: reply }]);
    await provider.generateText({ system: "s", messages: [QUESTION], ...(thinking === false ? { thinking } : {}) });
    return requests[0]?.body as Record<string, unknown>;
  };

  it("reaches each API in its own terms", async () => {
    const effort = "high";
    const openAi = await bodyFor({ provider: "openai", model: "gpt-5", effort }, openAiTextReply("ok"));
    expect(openAi.reasoning_effort).toBe("high");
    const claude = await bodyFor({ provider: "anthropic", model: "claude-opus-5-5", effort }, anthropicTextReply("ok"));
    expect(claude).toMatchObject({ output_config: { effort: "high" } });
    const gemini = await bodyFor({ provider: "google", model: "gemini-3-pro-preview", effort }, geminiTextReply("ok"));
    expect(gemini.generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: "high" } });
    const deepSeek = await bodyFor({ provider: "deepseek", model: "deepseek-v4-pro", effort }, openAiTextReply("ok"));
    expect(deepSeek).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "high" });
  });

  it("sets Qwen's thinking budget, unless the role has its own", async () => {
    const qwen = { provider: "qwen", model: "qwen3.8-max" } as const;
    expect((await bodyFor(qwen, openAiTextReply("ok"))).thinking_budget).toBe(QWEN_THINKING_BUDGET);
    expect((await bodyFor({ ...qwen, effort: "low" }, openAiTextReply("ok"))).thinking_budget).toBe(2048);
    expect(
      (await bodyFor({ ...qwen, effort: "low", thinkingBudget: 500 }, openAiTextReply("ok"))).thinking_budget,
    ).toBe(500);
  });

  it("sends nothing when unset, and drops to low when a retry asks for no thinking", async () => {
    expect(await bodyFor({ provider: "openai", model: "gpt-5" }, openAiTextReply("ok"))).not.toHaveProperty(
      "reasoning_effort",
    );
    const retry = await bodyFor({ provider: "openai", model: "gpt-5", effort: "max" }, openAiTextReply("ok"), false);
    expect(retry.reasoning_effort).toBe("low");
  });

  it("decides whether prompts may hurry the model", () => {
    const thinksFreely = (provider: ProviderKind, effort?: ModelRef["effort"]) =>
      createProvider({ provider, model: "m", ...(effort ? { effort } : {}) } as ModelRef, { env }).capabilities
        .thinksFreely;
    expect(thinksFreely("anthropic")).toBe(true);
    expect(thinksFreely("anthropic", "low")).toBe(false);
    expect(thinksFreely("qwen")).toBe(false);
    expect(thinksFreely("qwen", "high")).toBe(true);
  });
});
