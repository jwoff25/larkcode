import { ModelRefSchema } from "@larkcode/schema";
import { describe, expect, it, vi } from "vitest";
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
