import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderRequestError, StructuredOutputError } from "./errors.js";
import {
  addUsage,
  CUT_OFF_FEEDBACK,
  extractJson,
  generateObject,
  LONG_REPLY_CUT_OFF_FEEDBACK,
  schemaInstructions,
  withNote,
  withPerCallText,
} from "./structured.js";
import { scriptedProvider } from "./testing.js";
import type { Message } from "./types.js";

const StepsSchema = z.strictObject({
  steps: z.array(z.strictObject({ title: z.string().min(1), estLines: z.int().positive() })).min(1),
});
const valid = JSON.stringify({ steps: [{ title: "Parse flags", estLines: 40 }] });
const messages: Message[] = [{ role: "user", content: "Plan a CLI." }];

function request(maxAttempts?: number) {
  return { name: "steps", schema: StepsSchema, system: "You plan code.", messages, maxAttempts };
}

describe("generateObject", () => {
  it("returns the parsed value when the first reply is valid", async () => {
    const { provider, requests } = scriptedProvider([{ text: valid, usage: { inputTokens: 10, outputTokens: 4 } }]);

    const result = await generateObject(provider, request());

    expect(result).toEqual({
      value: { steps: [{ title: "Parse flags", estLines: 40 }] },
      attempts: 1,
      usage: { inputTokens: 10, outputTokens: 4 },
      warnings: [],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.json).toEqual({ name: "steps", schema: StepsSchema });
    expect(requests[0]?.system).toBe("You plan code.");
    expect(requests[0]?.messages).toEqual([
      {
        role: "user",
        content: `Plan a CLI.\n\n${schemaInstructions(StepsSchema)}`,
        stablePrefixLength: "Plan a CLI.".length,
      },
    ]);
  });

  it("sends invalid JSON back to the model and accepts the corrected reply", async () => {
    const { provider, requests } = scriptedProvider(["Sure! Here is the plan: steps = [...]", valid]);

    const result = await generateObject(provider, request());

    expect(result.attempts).toBe(2);
    expect(requests[1]?.messages).toEqual([
      ...withPerCallText(messages, schemaInstructions(StepsSchema)),
      { role: "assistant", content: "Sure! Here is the plan: steps = [...]" },
      { role: "user", content: expect.stringContaining("not valid JSON") },
    ]);
  });

  it("names the failing field when the JSON doesn't match the schema", async () => {
    const wrong = JSON.stringify({ steps: [{ title: "Parse flags", estLines: "forty" }] });
    const { provider, requests } = scriptedProvider([wrong, valid]);

    await generateObject(provider, request());

    const feedback = requests[1]?.messages.at(-1)?.content;
    expect(feedback).toContain("does not match the schema");
    expect(feedback).toContain("steps[0].estLines");
  });

  it("throws StructuredOutputError with every rejected attempt once attempts run out", async () => {
    const { provider, requests } = scriptedProvider(["nope", "{}", "still nope"]);

    const error = await generateObject(provider, request(3)).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect(requests).toHaveLength(3);
    if (!(error instanceof StructuredOutputError)) return;
    expect(error.providerId).toBe("fake:model");
    expect(error.attempts.map((a) => a.text)).toEqual(["nope", "{}", "still nope"]);
    expect(error.message).toContain("after 3 attempt(s)");
  });

  it("asks for a shorter reply when the previous one was cut off", async () => {
    const { provider, requests } = scriptedProvider([{ text: '{"steps": [', finishReason: "length" }, valid]);

    await generateObject(provider, request());

    expect(requests[1]?.messages.at(-1)?.content).toContain("cut off");
  });

  it("asks for the whole of a long reply again, worded more briefly, when it was cut off", async () => {
    const { provider, requests } = scriptedProvider([
      { text: `{"steps": ["${"long ".repeat(1000)}`, finishReason: "length" },
      valid,
    ]);

    await generateObject(provider, request());

    expect(requests[1]?.messages.at(-1)?.content).toBe(LONG_REPLY_CUT_OFF_FEEDBACK);
  });

  it("retries a cut-off reply without thinking, and doesn't send the cut-off text back", async () => {
    const { provider, requests } = scriptedProvider([
      { text: '{"steps": [', finishReason: "length" },
      "not json",
      valid,
    ]);

    const result = await generateObject(provider, request());

    expect(result.attempts).toBe(3);
    expect(requests[0]?.thinking).toBeUndefined();
    expect(requests[1]?.thinking).toBe(false);
    expect(requests[2]?.thinking).toBe(false);
    expect(requests[1]?.messages.at(-2)).toEqual({ role: "assistant", content: "(reply cut off)" });
    expect(requests[1]?.messages.at(-1)?.content).toBe(CUT_OFF_FEEDBACK);
  });

  it("keeps thinking on for retries after other problems", async () => {
    const { provider, requests } = scriptedProvider(["not json", valid]);

    await generateObject(provider, request());

    expect(requests[1]?.thinking).toBeUndefined();
  });

  it("replaces an empty reply with a placeholder, since some APIs reject empty assistant turns", async () => {
    const { provider, requests } = scriptedProvider(["  ", valid]);

    await generateObject(provider, request());

    expect(requests[1]?.messages.at(-2)).toEqual({ role: "assistant", content: "(empty reply)" });
  });

  it("sums usage and keeps distinct warnings across attempts", async () => {
    const { provider } = scriptedProvider([
      { text: "bad", usage: { inputTokens: 5 }, warnings: ["capped output"] },
      { text: valid, usage: { inputTokens: 7, outputTokens: 3 }, warnings: ["capped output"] },
    ]);

    const result = await generateObject(provider, request());

    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 3 });
    expect(result.warnings).toEqual(["capped output"]);
  });

  it("does not change the caller's messages array", async () => {
    const callerMessages: Message[] = [{ role: "user", content: "Plan a CLI." }];
    const { provider } = scriptedProvider(["bad", valid]);

    await generateObject(provider, { ...request(), messages: callerMessages });

    expect(callerMessages).toEqual([{ role: "user", content: "Plan a CLI." }]);
  });

  it("lets request errors through without retrying them", async () => {
    const failing = scriptedProvider([]).provider;
    let calls = 0;
    failing.generateText = async () => {
      calls++;
      throw new ProviderRequestError("fake:model", "request failed: 401");
    };

    await expect(generateObject(failing, request())).rejects.toThrow(ProviderRequestError);
    expect(calls).toBe(1);
  });

  it.each([0, -1, 1.5])("rejects maxAttempts %s", async (maxAttempts) => {
    const { provider } = scriptedProvider([valid]);
    await expect(generateObject(provider, request(maxAttempts))).rejects.toThrow(RangeError);
  });
});

describe("schemaInstructions", () => {
  it("asks for JSON matching the JSON Schema", () => {
    const text = schemaInstructions(StepsSchema);
    expect(text).toContain("single JSON value");
    expect(text).toContain('"estLines"');
  });
});

describe("withPerCallText", () => {
  it("adds the text to the last user message and keeps where the request ends", () => {
    const once = withPerCallText(
      [
        { role: "user", content: "first" },
        { role: "assistant", content: "reply" },
        { role: "user", content: "request" },
      ],
      "note",
    );
    const twice = withPerCallText(once, "contract");

    expect(twice[0]).toEqual({ role: "user", content: "first" });
    expect(twice[2]).toEqual({ role: "user", content: "request\n\nnote\n\ncontract", stablePrefixLength: 7 });
  });

  it("starts a user message when there is none", () => {
    expect(withPerCallText([], "contract")).toEqual([{ role: "user", content: "contract", stablePrefixLength: 0 }]);
  });
});

describe("withNote", () => {
  it("puts the text in the last tool result, or in the user's message when there is none", () => {
    const toolResults = ["a", "b"].map((id) => ({ id, name: "search", output: id }));
    const [message] = withNote([{ role: "user", content: "", toolResults }], "note");
    expect(message?.content).toBe("");
    expect(message?.toolResults?.map(({ output }) => output)).toEqual(["a", "b\n\nnote"]);
    expect(withNote([{ role: "user", content: "request" }], "note")[0]?.content).toBe("request\n\nnote");
  });
});

describe("extractJson", () => {
  it.each([
    ["plain JSON", '{"a":1}'],
    ["surrounding whitespace", '\n  {"a":1}  \n'],
    ["a json code fence", '```json\n{"a":1}\n```'],
    ["a bare code fence", '```\n{"a":1}\n```'],
    ["prose around the object", 'Here you go:\n{"a":1}\nHope that helps!'],
    ["thinking in <think> tags before it", '<think>Maybe {"a":2}?\nNo.</think>\n\n{"a":1}'],
    ["several thinking blocks before it", '<think>one</think> <think>two {</think>{"a":1}'],
  ])("reads %s", (_label, text) => {
    expect(extractJson(text)).toEqual({ ok: true, value: { a: 1 } });
  });

  it("keeps unicode intact", () => {
    expect(extractJson('{"title":"Añadir 🚀"}')).toEqual({ ok: true, value: { title: "Añadir 🚀" } });
  });

  it("reads non-object JSON values", () => {
    expect(extractJson("[1, 2]")).toEqual({ ok: true, value: [1, 2] });
  });

  it.each([
    ["empty", "", "empty"],
    ["not JSON", "I can't help with that.", "not valid JSON"],
    ["truncated", '{"a": [1, 2', "not valid JSON"],
  ])("explains a %s reply", (_label, text, problem) => {
    const result = extractJson(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(problem);
  });
});

describe("addUsage", () => {
  it("keeps a count undefined only while no call reported it", () => {
    expect(addUsage({}, {})).toEqual({ inputTokens: undefined, outputTokens: undefined });
    expect(addUsage({ inputTokens: 2 }, { inputTokens: 3, outputTokens: 1 })).toEqual({
      inputTokens: 5,
      outputTokens: 1,
    });
  });
});

describe("generateObject correcting a long reply in place", () => {
  const steps = Array.from({ length: 60 }, (_, i) => ({ title: `Step ${i} of a rather long plan`, estLines: i + 1 }));
  const wrong = JSON.stringify({ steps: steps.map((step, i) => (i === 7 ? { ...step, estLines: "eight" } : step)) });
  const fix = (value: string, path = "/steps/7/estLines") =>
    JSON.stringify({ changes: [{ path, action: "set", value }] });

  it("asks for only the corrections, and applies them", async () => {
    const { provider, requests } = scriptedProvider([wrong, fix("8")]);

    const result = await generateObject(provider, request());

    expect(result.value).toEqual({ steps });
    expect(result.attempts).toBe(2);
    expect(requests[1]?.json?.name).toBe("steps_repair");
    const feedback = requests[1]?.messages.at(-1)?.content;
    expect(feedback).toContain('- "/steps/7/estLines" (now "eight"):');
    expect(feedback).toContain("don't write it again");
    expect(requests[1]?.retryReason).toContain("steps[7].estLines");
    expect(requests[0]?.retryReason).toBeUndefined();
  });

  it("goes on correcting what is still wrong afterwards", async () => {
    const { provider, requests } = scriptedProvider([wrong, fix("-8"), fix("8")]);
    expect((await generateObject(provider, request())).value).toEqual({ steps });
    expect(requests[2]?.messages.at(-1)?.content).toContain('"/steps/7/estLines" (now -8)');
  });

  it("takes the whole value from a model that sends it anyway", async () => {
    const { provider } = scriptedProvider([wrong, JSON.stringify({ steps })]);
    expect((await generateObject(provider, request())).value).toEqual({ steps });
  });

  it.each([
    ["can't be read", "I fixed it!"],
    ["don't fit", fix("8", "/steps/700/estLines")],
  ])("asks once more for corrections that %s, then for the whole value", async (_name, reply) => {
    const { provider, requests } = scriptedProvider([wrong, reply, reply, JSON.stringify({ steps })]);
    expect((await generateObject(provider, request())).value).toEqual({ steps });
    expect(requests.map((r) => r.json?.name)).toEqual(["steps", "steps_repair", "steps_repair", "steps"]);
    expect(requests[2]?.messages.at(-1)?.content).toContain("couldn't be used");
    expect(requests[3]?.messages.at(-1)?.content).toContain("the whole of it");
  });

  it("applies corrections from a model that was asked for the whole value", async () => {
    const { provider } = scriptedProvider([wrong, "Fixed!", "Fixed!", fix("8")]);
    expect((await generateObject(provider, request())).value).toEqual({ steps });
  });

  it("keeps the corrections that work and asks only for the others", async () => {
    const both = JSON.stringify({
      changes: [
        { path: "/steps/0/title", action: "set", value: '"First"' },
        { path: "/steps/700/estLines", action: "set", value: "8" },
      ],
    });
    const { provider } = scriptedProvider([both, fix("8")]);

    const { value } = await generateObject(provider, { ...request(), draft: { steps } });

    expect(value.steps[0]?.title).toBe("First");
    expect(value.steps[7]?.estLines).toBe(8);
  });

  it("takes values written as plain JSON, and an entry's fields beside its path", async () => {
    const slips = JSON.stringify({
      changes: [
        { path: "/steps/7/estLines", action: "set", value: 99 },
        { path: "/steps/0", action: "insert", title: "Before", estLines: 3 },
        { path: "/steps/1", action: "set", value: { title: "Whole", estLines: 4 } },
      ],
    });
    const { provider, requests } = scriptedProvider([slips]);

    const { value } = await generateObject(provider, { ...request(), draft: { steps } });

    expect(requests).toHaveLength(1);
    expect(value.steps[0]).toEqual({ title: "Before", estLines: 3 });
    expect(value.steps[2]).toEqual({ title: "Whole", estLines: 4 });
    expect(value.steps[8]?.estLines).toBe(99);
  });

  it("asks for a reply that is wrong all over again in full", async () => {
    const allWrong = JSON.stringify({ steps: steps.map((step) => ({ ...step, estLines: "?" })) });
    const { provider, requests } = scriptedProvider([allWrong, JSON.stringify({ steps })]);
    await generateObject(provider, request());
    expect(requests[1]?.json?.name).toBe("steps");
  });

  it("corrects an earlier answer the request brings along, but has a short one written again", async () => {
    const { provider, requests } = scriptedProvider([fix("99"), valid]);

    const long = await generateObject(provider, { ...request(), draft: { steps } });
    await generateObject(provider, { ...request(), draft: JSON.parse(valid) });

    expect(long.value.steps[7]).toEqual({ ...steps[7], estLines: 99 });
    expect(long.attempts).toBe(1);
    expect(requests[0]?.messages[0]?.content).toContain("must still match this JSON Schema");
    expect(requests[1]?.json?.name).toBe("steps");
  });
});
