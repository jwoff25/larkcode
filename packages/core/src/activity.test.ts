import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import {
  type Activity,
  formatDuration,
  MODEL_ACTIVITY_INTERVAL_MS,
  reportActivity,
  reportingCalls,
  trackActivity,
  withActivity,
} from "./activity.js";

/** Runs `action` and returns what it reported. */
async function collect(action: () => Promise<unknown>): Promise<Activity[]> {
  const seen: Activity[] = [];
  await withActivity((activity) => seen.push(activity), action).catch(() => undefined);
  return seen;
}

describe("activity", () => {
  it("reaches the listener of the action that reports it, through any await", async () => {
    const seen = await collect(async () => {
      await Promise.resolve();
      reportActivity({ key: "a", message: "Doing a" });
    });

    expect(seen).toEqual([{ key: "a", message: "Doing a" }]);
  });

  it("goes nowhere outside an action, and never to another action's listener", async () => {
    reportActivity({ key: "lost", message: "Nobody listens" });
    const [first, second] = await Promise.all([
      collect(async () => reportActivity({ key: "1", message: "first" })),
      collect(async () => reportActivity({ key: "2", message: "second" })),
    ]);

    expect(first).toEqual([{ key: "1", message: "first" }]);
    expect(second).toEqual([{ key: "2", message: "second" }]);
  });

  it("tracks a sub-step on one key: running, then done with its time, or stopped when it throws", async () => {
    const seen = await collect(async () => {
      await trackActivity("Committing", async () => undefined);
      await trackActivity("Failing", async () => {
        throw new Error("no");
      });
    });

    expect(seen.map(({ message, done }) => ({ message, done }))).toEqual([
      { message: "Committing...", done: undefined },
      { message: "Committing: done in 0s", done: true },
      { message: "Failing...", done: undefined },
      { message: "Failing: stopped after 0s", done: true },
    ]);
    expect(seen[0]?.key).toBe(seen[1]?.key);
    expect(seen[2]?.key).not.toBe(seen[0]?.key);
  });

  it("formats durations as seconds, then minutes and seconds", () => {
    expect([formatDuration(400), formatDuration(59_000), formatDuration(85_000)]).toEqual(["0s", "59s", "1m 25s"]);
  });
});

describe("reportingCalls", () => {
  it("reports waiting, how much the model has written at most once a second, and how long it took", async () => {
    let now = 0;
    const { provider } = scriptedProvider(["{}"]);
    const streaming = {
      ...provider,
      id: "alibaba-token-plan:qwen3.8-max",
      generateText: async (request: Parameters<typeof provider.generateText>[0]) => {
        request.onReasoning?.("Let me think.");
        now += MODEL_ACTIVITY_INTERVAL_MS;
        request.onReasoning?.(" More.");
        request.onText?.("{");
        now += MODEL_ACTIVITY_INTERVAL_MS / 2;
        request.onText?.("}"); // under a second since the last report: not reported
        now += 84_000;
        return provider.generateText(request);
      },
    };
    const reasoning: string[] = [];

    const seen = await collect(() =>
      reportingCalls(streaming, "chunker", () => now).generateText({
        system: "s",
        messages: [],
        onReasoning: (delta) => reasoning.push(delta),
      }),
    );

    expect(seen.map(({ message, done }) => ({ message, done }))).toEqual([
      { message: "Waiting for the chunker (qwen3.8-max)...", done: undefined },
      { message: "Chunker (qwen3.8-max) is thinking: 19 characters of reasoning so far", done: undefined },
      { message: "Chunker (qwen3.8-max) answered in 1m 26s", done: true },
    ]);
    expect(new Set(seen.map((a) => a.key)).size).toBe(1);
    expect(reasoning).toEqual(["Let me think.", " More."]);
  });

  it("says when the model stopped, and rethrows", async () => {
    const failing = { ...scriptedProvider([]).provider };

    const seen = await collect(() => reportingCalls(failing, "reconciler").generateText({ system: "s", messages: [] }));

    expect(seen.at(-1)).toMatchObject({ message: "Reviewer (model) stopped after 0s", done: true });
  });
});
