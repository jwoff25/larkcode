import type { ModelRef } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createProvider } from "./factory.js";
import { generateObject } from "./structured.js";

const env = { DEEPSEEK_API_KEY: "k", ALIBABA_TOKEN_PLAN_API_KEY: "k" };
const MODELS: ModelRef[] = [
  { provider: "deepseek", model: "deepseek-v4.1-flash" },
  { provider: "alibaba-token-plan", model: "deepseek-v4.1-flash" },
  { provider: "openai-compatible", model: "some-model", baseUrl: "http://localhost:1/v1" },
];

const piece = (content: string, finish: string | null = null) => ({
  ...{ id: "c", object: "chat.completion.chunk", created: 0, model: "m" },
  choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: finish }],
});
const FAILURE = { error: { code: "internal_server_error", message: "Inference engine abort", type: "server_error" } };

/** A server that streams each of `replies` in turn, each a list of events. */
function streaming(replies: readonly (readonly object[])[]) {
  const seen = { requests: 0 };
  const fetch: typeof globalThis.fetch = async () => {
    const events = replies[seen.requests++] ?? [];
    const body = [...events.map((event) => JSON.stringify(event)), "[DONE]"]
      .map((data) => `data: ${data}\n\n`)
      .join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  return { fetch, seen };
}

const asked = { system: "", messages: [{ role: "user" as const, content: "Go." }] };
const object = { ...asked, name: "reply", schema: z.strictObject({ ok: z.boolean() }) };
const broken = [piece('{"ok":'), FAILURE];
const whole = [piece('{"ok":true}', "stop")];

describe("a reply that breaks off when the server fails", () => {
  it.each(MODELS)("says what the server said, and that asking again may work: %o", async (ref) => {
    const provider = createProvider(ref, { env, fetch: streaming([broken]).fetch });
    const failure = provider.generateText(asked);
    await expect(failure).rejects.toThrow("request failed: Inference engine abort");
    await expect(failure).rejects.toMatchObject({ hasBrokenOff: true });
  });

  it.each(MODELS)("is asked for once more when it is an object: %o", async (ref) => {
    const once = streaming([broken, whole]);
    const reply = await generateObject(createProvider(ref, { env, fetch: once.fetch }), object);
    expect(reply.value).toEqual({ ok: true });
    const twice = streaming([broken, broken, whole]);
    await expect(generateObject(createProvider(ref, { env, fetch: twice.fetch }), object)).rejects.toThrow("abort");
    expect(twice.seen.requests).toBe(2);
  });

  it("isn't what a refused request is", async () => {
    const refused = async () => new Response(JSON.stringify(FAILURE), { status: 400 });
    const provider = createProvider(MODELS[0] as ModelRef, { env, fetch: refused });
    await expect(provider.generateText(asked)).rejects.toMatchObject({ isRefused: true, hasBrokenOff: false });
  });
});
