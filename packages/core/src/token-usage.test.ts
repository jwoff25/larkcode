import type { LogEvent, Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { HarnessStore } from "./store.js";
import { useTempDirs } from "./test-utils.js";
import { formatTokens, readTokenUsage, summarizeTokenUsage } from "./token-usage.js";

const tempDir = useTempDirs();

const call = (role: Role, counts: object, ts = "2026-12-18T10:00:00.000Z") =>
  ({ ts, type: "model-call", role, name: "x", ms: 1, outcome: "ok", ...counts }) as LogEvent;

describe("summarizeTokenUsage", () => {
  it("adds up the model calls in all and per role, cached input and missing counts included", () => {
    const summary = summarizeTokenUsage([
      call("chunker", { inputTokens: 1000, cacheReadTokens: 600, outputTokens: 200 }, "2026-12-18T09:00:00.000Z"),
      { ts: "2026-12-18T09:01:00.000Z", type: "check", step: "build", ms: 5, exitCode: 0 },
      call("explainer", { inputTokens: 300, outputTokens: 50 }),
      call("chunker", {}),
    ]);

    expect(summary).toEqual({
      total: { calls: 3, inputTokens: 1300, cacheReadTokens: 600, outputTokens: 250 },
      byRole: [
        { role: "chunker", calls: 2, inputTokens: 1000, cacheReadTokens: 600, outputTokens: 200 },
        { role: "explainer", calls: 1, inputTokens: 300, cacheReadTokens: 0, outputTokens: 50 },
      ],
      since: "2026-12-18T09:00:00.000Z",
    });
  });

  it("counts what was sent in requests stopped at the thinking limit", () => {
    const { total } = summarizeTokenUsage([call("chunker", { inputTokens: 1000, stoppedInputTokens: 900 })]);
    expect(total.inputTokens).toBe(1900);
  });

  it("is empty for a log with no model calls", () => {
    expect(summarizeTokenUsage([])).toEqual({
      total: { calls: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      byRole: [],
    });
  });
});

describe("readTokenUsage", () => {
  it("reads the project's log", async () => {
    const root = await tempDir();
    await new HarnessStore(root).appendLog(call("planner", { inputTokens: 5, outputTokens: 1 }));

    expect((await readTokenUsage(root)).total).toEqual({
      calls: 1,
      inputTokens: 5,
      cacheReadTokens: 0,
      outputTokens: 1,
    });
  });
});

describe("formatTokens", () => {
  it.each([
    [950, "950"],
    [12_345, "12.3k"],
    [40_000, "40k"],
    [1_250_000, "1.3M"],
  ])("%i reads %s", (count, text) => {
    expect(formatTokens(count)).toBe(text);
  });
});
