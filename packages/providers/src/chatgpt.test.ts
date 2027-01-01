import { ModelRefSchema } from "@larkcode/schema";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { GetChatGptToken } from "./chatgpt.js";
import { createProvider } from "./factory.js";
import { eventStream, type FakeChatGptOptions, fakeChatGpt, responsesStream } from "./testing.js";

function setup(options: FakeChatGptOptions = {}) {
  const server = fakeChatGpt(options);
  const getToken = vi.fn<GetChatGptToken>(async ({ rejected } = {}) => (rejected ? "renewed" : "saved"));
  const provider = createProvider(ModelRefSchema.parse({ provider: "chatgpt", model: "gpt-6.2-sol" }), {
    env: {},
    chatGptToken: getToken,
    fetch: server.fetch,
  });
  const ask = () =>
    provider.generateText({
      system: "Be brief.",
      maxOutputTokens: 100,
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
        { role: "user", content: "Again" },
      ],
    });
  return { ...server, provider, getToken, ask };
}

const errorReply = (status: number, code: string) => () =>
  Response.json({ error: { code, message: code } }, { status });

describe("chatgpt provider", () => {
  it("sends requests the way a ChatGPT plan takes them", async () => {
    const { ask, requests } = setup();

    const reply = await ask();

    expect(reply).toMatchObject({ text: "ok", finishReason: "stop", usage: { inputTokens: 5, outputTokens: 2 } });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.openai.com/v1/responses");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer saved");
    const body = requests[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ model: "gpt-6.2-sol", store: false, stream: true });
    expect(body).not.toHaveProperty("max_output_tokens");
    expect((body.input as { role: string }[]).map((item) => item.role)).toEqual([
      "developer",
      "user",
      "assistant",
      "user",
    ]);
  });

  it("sends tool calls back with the reasoning they came with, as the plan stores nothing", async () => {
    const reasoning = { type: "reasoning", id: "rs_1", encrypted_content: "sealed", summary: [] };
    const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "read_file" };
    const args = '{"path":"a.ts"}';
    const events = [
      { type: "response.created", response: { id: "resp_1", created_at: 0, model: "gpt-test" } },
      { type: "response.output_item.added", output_index: 0, item: reasoning },
      { type: "response.output_item.done", output_index: 0, item: reasoning },
      { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: args },
      { type: "response.output_item.done", output_index: 1, item: { ...call, arguments: args, status: "completed" } },
      { type: "response.completed", response: { id: "resp_1", usage: { input_tokens: 5, output_tokens: 2 } } },
    ];
    const respond = vi.fn(() => responsesStream("Nothing.")).mockImplementationOnce(() => eventStream(events));
    const { provider, requests } = setup({ respond });
    const tools = [{ name: "read_file", description: "Reads a file.", input: z.strictObject({ path: z.string() }) }];
    const question = { role: "user" as const, content: "What is in a.ts?" };

    const first = await provider.generateText({ system: "s", messages: [question], tools });
    const second = await provider.generateText({
      system: "s",
      messages: [
        question,
        { role: "assistant", content: first.text, toolCalls: first.toolCalls, turn: first.turn },
        { role: "user", content: "", toolResults: [{ id: "call_1", name: "read_file", output: "export {};" }] },
      ],
      tools,
    });

    expect(first.toolCalls).toEqual([{ id: "call_1", name: "read_file", input: { path: "a.ts" } }]);
    expect(second.text).toBe("Nothing.");
    const body = requests[1]?.body as { input: unknown[] };
    expect(body.input.slice(-3)).toMatchObject([
      { type: "reasoning", encrypted_content: "sealed" },
      { type: "function_call", call_id: "call_1", name: "read_file", arguments: args },
      { type: "function_call_output", call_id: "call_1", output: "export {};" },
    ]);
  });

  it("names each conversation with a cache key and a session, the same for all its steps", async () => {
    const { provider, requests } = setup();
    const start = { role: "user" as const, content: "Write the chunk.", stablePrefixLength: 16 };
    const later = [
      { role: "assistant" as const, content: "Done." },
      { role: "user" as const, content: "Fix it." },
    ];
    const ask = (content: string, messages = [{ ...start, content }]) =>
      provider.generateText({ system: "s", messages });

    await ask("Write the chunk.");
    await ask("Write the chunk. Hurry.");
    await provider.generateText({ system: "s", messages: [start, ...later] });
    await ask("Something else entirely.");

    const keys = requests.map((request) => (request.body as { prompt_cache_key: string }).prompt_cache_key);
    expect(keys[0]).toMatch(/^larkcode-[0-9a-f]{32}$/);
    expect(keys.slice(1, 3)).toEqual([keys[0], keys[0]]);
    expect(keys[3]).not.toBe(keys[0]);
    for (const name of ["session_id", "session-id"]) {
      expect(requests.map(({ headers }) => headers.get(name))).toEqual(keys);
    }
  });

  it("gives conversations that start with the same long text the same key, whatever follows it", async () => {
    const { provider, requests } = setup();
    const ask = (design: string, chunk: string) =>
      provider.generateText({ system: "s", messages: [{ role: "user", content: `${design}\n\n${chunk}` }] });
    const design = "The design. ".repeat(400);

    await ask(design, "Chunk 1");
    await ask(design, "Chunk 2");
    await ask(`Another ${design}`, "Chunk 2");

    const keys = requests.map((request) => (request.body as { prompt_cache_key: string }).prompt_cache_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("goes on without the cache key when the plan refuses it", async () => {
    const message = "Unsupported parameter: prompt_cache_key";
    const respond = ({ body }: { body: unknown }) =>
      JSON.stringify(body).includes("prompt_cache_key")
        ? Response.json({ error: { message } }, { status: 400 })
        : responsesStream("ok");
    const { ask, requests } = setup({ respond });

    expect((await ask()).text).toBe("ok");
    expect((await ask()).text).toBe("ok");

    expect(requests.map(({ body }) => JSON.stringify(body).includes("prompt_cache_key"))).toEqual([true, false, false]);
  });

  it("renews a refused token and sends the request again", async () => {
    const { ask, refused, getToken, requests } = setup();
    refused.add("saved");

    expect((await ask()).text).toBe("ok");

    expect(getToken).toHaveBeenLastCalledWith({ rejected: "saved" });
    expect(requests.map((r) => r.headers.get("authorization"))).toEqual(["Bearer saved", "Bearer renewed"]);
  });

  it("asks to sign in again when the renewed token is refused too", async () => {
    const { ask, refused, requests } = setup();
    refused.add("saved").add("renewed");
    await expect(ask()).rejects.toThrow(/Sign in again/);
    expect(requests).toHaveLength(2);
  });

  it("explains a plan's usage limit, without retrying", async () => {
    const { ask, requests } = setup({ respond: errorReply(429, "subscription_sharing_usage_limit_exceeded") });
    await expect(ask()).rejects.toThrow(/usage limit of your ChatGPT plan.*chatgpt\.com\/settings\/usage/);
    expect(requests).toHaveLength(1);
  });

  it("says when a usage limit ends and which one it is, when OpenAI does", async () => {
    const error = {
      code: "subscription_sharing_usage_limit_exceeded",
      message: "You've hit the 5-hour limit.",
      resets_at: Date.UTC(2099, 4, 6, 12) / 1000,
    };
    const { ask } = setup({ respond: () => Response.json({ error }, { status: 429 }) });
    await expect(ask()).rejects.toThrow(/It resets on May \d, 2099.*OpenAI says: "You've hit the 5-hour limit"/);
    const headers = { "retry-after": "3600" };
    const { code } = error;
    const bare = setup({ respond: () => Response.json({ error: { code, message: code } }, { status: 429, headers }) });
    await expect(bare.ask()).rejects.toThrow(/choose another model in Settings\. It resets on /);
  });

  it("explains an error that arrives once the reply has started", async () => {
    const error = { code: "subscription_sharing_usage_limit_exceeded", message: "limit" };
    const failed = { type: "response.failed", sequence_number: 1, response: { error } };
    const { ask, requests } = setup({ respond: () => eventStream([failed]) });
    await expect(ask()).rejects.toThrow(/usage limit of your ChatGPT plan/);
    expect(requests).toHaveLength(1);
  });

  it("tries again when ChatGPT can't check the plan for a moment", async () => {
    const busy = errorReply(503, "subscription_sharing_usage_unavailable");
    const respond = vi.fn(() => responsesStream("ok")).mockImplementationOnce(busy);
    expect((await setup({ respond }).ask()).text).toBe("ok");
  });

  it("fails a reply that stops before it is complete", async () => {
    const { ask } = setup({ respond: () => responsesStream("half", { isCutOff: true }) });
    await expect(ask()).rejects.toThrow(/interrupted/);
  });

  it("needs a sign-in", () => {
    const ref = ModelRefSchema.parse({ provider: "chatgpt", model: "gpt-6.2-sol" });
    expect(() => createProvider(ref, { env: {} })).toThrow(/ChatGPT sign-in/);
  });

  it("can't be pointed at another server or given a key", () => {
    const ref = { provider: "chatgpt", model: "gpt-6.2-sol" };
    expect(ModelRefSchema.safeParse({ ...ref, baseUrl: "https://evil.example" }).success).toBe(false);
    expect(ModelRefSchema.safeParse({ ...ref, apiKeyEnv: "OPENAI_API_KEY" }).success).toBe(false);
    expect(ModelRefSchema.safeParse({ ...ref, maxOutputTokens: 100 }).success).toBe(false);
  });
});
