import { defaultConfig, emptyChat, type LogEvent } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { contextPercent, contextUsage } from "./context-usage.js";

const config = {
  ...defaultConfig("pro"),
  models: {
    planner: { provider: "anthropic" as const, model: "claude" },
    chunker: { provider: "ollama" as const, model: "qwen", maxContext: 32_000 },
  },
};
const call = (fields: Partial<Extract<LogEvent, { type: "model-call" }>>): LogEvent => ({
  ts: "2026-12-27T10:00:00.000Z",
  type: "model-call",
  role: "planner",
  name: "chat_triage",
  ms: 1,
  outcome: "ok",
  ...fields,
});

describe("contextUsage", () => {
  it("takes each role's latest prompt, and the latest chat message, against the windows in the config", () => {
    const usage = contextUsage(
      config,
      [
        call({ inputTokens: 10_000 }),
        call({ inputTokens: 50_000, promptTokens: 48_000 }),
        call({ role: "chunker", name: "chunk_code", promptTokens: 8_000 }),
        call({ name: "spec", inputTokens: 90_000 }),
        call({ role: "explainer", name: "chunk_explanation", inputTokens: 5 }),
      ],
      emptyChat(),
    );

    expect(usage.chat).toEqual({
      role: "planner",
      model: "anthropic:claude",
      promptTokens: 50_000,
      maxContext: 200_000,
      isEstimate: false,
    });
    expect(usage.byRole.map((use) => [use.role, use.promptTokens, use.isEstimate])).toEqual([
      ["planner", 90_000, false],
      ["chunker", 8_000, true],
    ]);
  });

  it("goes by the estimate when a server cut the prompt and reported only what was left", () => {
    const { byRole } = contextUsage(
      config,
      [call({ role: "chunker", name: "chunk_code", inputTokens: 32_000, promptTokens: 48_000 })],
      emptyChat(),
    );

    expect(byRole[0]).toMatchObject({ promptTokens: 48_000, isEstimate: true });
    expect(byRole.map(contextPercent)).toEqual([150]);
  });

  it("is empty before any call", () => {
    expect(contextUsage(config, [], emptyChat())).toEqual({
      chat: null,
      byRole: [],
      conversation: { summarizedTurns: 0, recentTurns: 0 },
    });
  });
});
