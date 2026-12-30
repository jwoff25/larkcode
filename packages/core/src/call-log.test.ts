import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { MAX_RETRY_REASON } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { forChunk, logCheckRun, loggingCalls } from "./call-log.js";
import { HarnessStore } from "./store.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("loggingCalls", () => {
  it("records each model request with its role, what it asked for and how long it took", async () => {
    const store = new HarnessStore(await tempDir());
    const { provider } = scriptedProvider(['{"ok":true}']);
    const logged = loggingCalls(provider, "chunker", store);

    const response = await logged.generateText({
      system: "S",
      messages: [{ role: "user", content: "Hi" }],
      json: { name: "chunk_code", schema: {} as never },
    });

    expect(response.text).toBe('{"ok":true}');
    expect(logged.id).toBe(provider.id);
    const [event] = await store.readLog();
    expect(event).toMatchObject({ type: "model-call", role: "chunker", name: "chunk_code", outcome: "ok" });
    expect(event?.type === "model-call" && event.ms).toBeGreaterThanOrEqual(0);
  });

  it("records the model and the token counts it reported, cache reads and writes included", async () => {
    const store = new HarnessStore(await tempDir());
    const usage = { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: undefined };
    const { provider } = scriptedProvider([{ text: "ok", usage }]);

    await loggingCalls(provider, "explainer", store).generateText({ system: "S", messages: [] });

    const [event] = await store.readLog();
    expect(event).toMatchObject({ model: provider.id, inputTokens: 1000, outputTokens: 50, cacheReadTokens: 800 });
    expect(event).not.toHaveProperty("cacheWriteTokens");
  });

  it("records which chunk a call was for, also when two are written at once", async () => {
    const store = new HarnessStore(await tempDir());
    const { provider } = scriptedProvider(["a", "b", "c"]);
    const ask = () => loggingCalls(provider, "chunker", store).generateText({ system: "S", messages: [] });

    await Promise.all([forChunk("001", ask), forChunk("002", ask)]);
    await ask();

    const ids = (await store.readLog()).map((event) => (event.type === "model-call" ? event.chunkId : "other"));
    expect(ids.slice(0, 2).sort()).toEqual(["001", "002"]);
    expect(ids[2]).toBeUndefined();
  });

  it("records why a reply was asked for again, what it called, and a request stopped at the thinking limit", async () => {
    const store = new HarnessStore(await tempDir());
    const { provider } = scriptedProvider([
      {
        text: "ok",
        stopped: { inputTokens: 900, outputTokens: 40 },
        toolCalls: [{ id: "1", name: "edit_file", input: {} }],
      },
    ]);

    await loggingCalls(provider, "explainer", store).generateText({
      system: "S",
      messages: [],
      retryReason: "x".repeat(MAX_RETRY_REASON + 1),
    });

    const [event] = await store.readLog();
    expect(event).toMatchObject({
      stoppedInputTokens: 900,
      tools: ["edit_file"],
      retryReason: "x".repeat(MAX_RETRY_REASON),
    });
  });

  it("records a failed request too, then rethrows it", async () => {
    const store = new HarnessStore(await tempDir());
    const failing = loggingCalls(
      {
        id: "fake:model",
        capabilities: { maxContext: 1_000_000, structuredOutput: "native" },
        generateText: () => Promise.reject(new ProviderRequestError("fake:model", "timed out")),
      },
      "planner",
      store,
    );

    await expect(failing.generateText({ system: "S", messages: [] })).rejects.toThrow("timed out");
    expect(await store.readLog()).toEqual([expect.objectContaining({ name: "text", outcome: "failed" })]);
  });
});

describe("logCheckRun", () => {
  it("records a check command's step, duration and exit code", async () => {
    const store = new HarnessStore(await tempDir());

    await logCheckRun(store)({ step: "test", ms: 1234, result: { exitCode: null, timedOut: true, output: "" } });

    expect(await store.readLog()).toEqual([
      { ts: expect.any(String), type: "check", step: "test", ms: 1234, exitCode: null },
    ]);
  });
});
