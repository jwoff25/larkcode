import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { LoopSpending, MAX_UNCACHED_LOOP_TOKENS } from "./loop-spending.js";

const LARGE = MAX_UNCACHED_LOOP_TOKENS * 0.6;
const stopped = { inputTokens: LARGE + 1_000, outputTokens: 10_000 };
const spendingAfter = (...replies: Parameters<LoopSpending["add"]>[]) => {
  const spending = new LoopSpending(scriptedProvider([]).provider);
  for (const reply of replies) spending.add(...reply);
  return spending.isSpent;
};

describe("LoopSpending", () => {
  it("counts a request stopped at the thinking limit whole when nothing is cached", () => {
    expect(spendingAfter([{ inputTokens: 1_000 }], [{ inputTokens: 1_000 }, stopped])).toBe(false);
    expect(spendingAfter([{ inputTokens: LARGE }, stopped])).toBe(true);
  });

  it("counts only what was new in it where the cache works", () => {
    const cached = { inputTokens: LARGE, cacheReadTokens: LARGE - 1_000 };
    expect(spendingAfter([cached], [cached, stopped], [cached, stopped], [cached, stopped])).toBe(false);
  });
});
