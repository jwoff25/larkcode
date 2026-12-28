import type { ModelProvider } from "@larkcode/providers";
import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { type Activity, withActivity } from "./activity.js";
import { summaryPrompt } from "./compaction.js";
import { clipToTokens, promptAllowance, promptRoom } from "./context-window.js";
import { LarkCodeError } from "./errors.js";
import { withProjectGuidance } from "./project-guidance.js";
import { callRole } from "./role-call.js";

const provider = (maxContext: number, maxOutput?: number): ModelProvider => ({
  ...scriptedProvider([]).provider,
  capabilities: { maxContext, structuredOutput: "native", ...(maxOutput === undefined ? {} : { maxOutput }) },
});

describe("promptRoom", () => {
  it("leaves room for the reply: the model's limit, but at most a quarter of the window", async () => {
    expect(await promptRoom(provider(200_000))).toBe(184_000);
    expect(await promptRoom(provider(200_000, 32_000))).toBe(168_000);
    expect(await promptRoom(provider(8_000, 32_000))).toBe(6_000);
  });

  it("leaves room for the project's instructions, which are added after the prompt is built", async () => {
    const guided = withProjectGuidance(provider(200_000), async () => "a".repeat(3_600));

    expect(await promptRoom(guided)).toBe(183_000);
  });
});

describe("promptAllowance", () => {
  it("shares a small window out, and caps the conversation on a large one", async () => {
    expect(await promptAllowance(provider(32_000))).toEqual({ project: 8_000, history: 2_400, lookups: 4_000 });
    expect((await promptAllowance(provider(1_000_000))).history).toBe(60_000);
    expect((await promptAllowance(provider(256_000))).history).toBeLessThan(60_000);
    expect((await promptAllowance(provider(8_000))).history).toBe(1_500);
  });
});

describe("clipToTokens", () => {
  it("cuts long text and says so, and leaves the rest alone", () => {
    expect(clipToTokens("short", 10)).toBe("short");
    expect(clipToTokens("a".repeat(720), 100)).toBe(`${"a".repeat(360)}\n[... cut to fit the model's context window]`);
  });
});

describe("a prompt that doesn't fit", () => {
  const send = async (model: ModelProvider) => {
    const activities: Activity[] = [];
    const prompt = summaryPrompt("planner");
    const messages = prompt.render({ what: "it", text: "a".repeat(40_000), maxTokens: 100 });
    const result = await withActivity(
      (activity) => activities.push(activity),
      () => callRole(model, prompt, messages).catch((err: unknown) => err),
    );
    return { result, notes: activities.filter((a) => a.isNote).map((a) => a.message) };
  };

  it("is still sent, with a note on what to do", async () => {
    const { result, notes } = await send(scriptedProvider(['{"summary":"ok"}'], { maxContext: 8_192 }).provider);

    expect(result).toMatchObject({ value: { summary: "ok" } });
    expect(notes).toEqual([
      expect.stringMatching(/^This request is about 11\.\dk tokens.*model's 8\.2k context window/),
    ]);
  });

  it("explains the likely cause when the model refuses it", async () => {
    const { result } = await send({
      ...provider(8_192),
      generateText: async () => {
        throw new ProviderRequestError("fake:model", "request failed: too long");
      },
    });

    expect(result).toBeInstanceOf(LarkCodeError);
    expect(String(result)).toMatch(/request failed: too long.*raise its context size in Settings/);
  });

  it("says nothing when the prompt fits", async () => {
    const { notes } = await send(scriptedProvider(['{"summary":"ok"}']).provider);

    expect(notes).toEqual([]);
  });
});
