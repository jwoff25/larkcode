import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Config, defaultConfig, type LogEvent } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { HarnessValidationError, LarkCodeError } from "./errors.js";
import { projectStateDir, projectsDir } from "./state-dir.js";
import { HarnessStore } from "./store.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

async function storeWithFile(file: string, contents: string): Promise<HarnessStore> {
  const root = await tempDir();
  await mkdir(projectStateDir(root), { recursive: true });
  await writeFile(join(projectStateDir(root), file), contents);
  return new HarnessStore(root);
}

describe("HarnessStore", () => {
  it("round-trips config, plan and cursor", async () => {
    const store = new HarnessStore(await tempDir());
    expect(await store.exists()).toBe(false);
    const plan = { chunks: [] };
    const cursor = { chunkId: null, phase: "SPEC", approvedSha: null, attempt: 0 } as const;
    await Promise.all([store.writeConfig(defaultConfig("pro")), store.writePlan(plan), store.writeCursor(cursor)]);
    expect(await store.exists()).toBe(true);
    expect(await store.readConfig()).toEqual(defaultConfig("pro"));
    expect(await store.readPlan()).toEqual(plan);
    expect(await store.readCursor()).toEqual(cursor);
  });

  it("writes pretty JSON with a trailing newline and leaves no temp files behind", async () => {
    const store = new HarnessStore(await tempDir());
    await store.writeConfig(defaultConfig());
    await store.writeConfig(defaultConfig("pro"));
    expect(await store.readText("config.json")).toBe(`${JSON.stringify(defaultConfig("pro"), null, 2)}\n`);
    expect(await readdir(store.dir)).toEqual(["config.json"]);
  });

  it("refuses to write an invalid file", async () => {
    const store = new HarnessStore(await tempDir());
    const bad: unknown = { ...defaultConfig(), mode: "yolo" };
    // Simulates a caller that bypassed the type system, e.g. with data from outside the process.
    await expect(store.writeConfig(bad as Config)).rejects.toBeInstanceOf(HarnessValidationError);
    expect(await store.exists()).toBe(false);
  });

  it("reports which file and field is invalid on read", async () => {
    const store = await storeWithFile("cursor.json", JSON.stringify({ chunkId: null, phase: "NOPE" }));
    const err = await store.readCursor().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HarnessValidationError);
    expect(String(err)).toMatch(/cursor\.json is invalid:\n.*phase/);
  });

  it("reports a missing file", async () => {
    const store = new HarnessStore(await tempDir());
    await expect(store.readPlan()).rejects.toThrow(/plan\.json is invalid:\n.*file is missing/);
  });

  it("reports unparseable JSON and keeps the parser error as the cause", async () => {
    const store = await storeWithFile("plan.json", "{not json");
    const err = await store.readPlan().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HarnessValidationError);
    expect(err instanceof Error && err.cause).toBeInstanceOf(SyntaxError);
  });

  it("throws a LarkCodeError when the state folder is a file, not a folder", async () => {
    const root = await tempDir();
    await mkdir(projectsDir(), { recursive: true });
    await writeFile(projectStateDir(root), "");
    await expect(new HarnessStore(root).exists()).rejects.toThrow(LarkCodeError);
  });

  it("appends and reads log events", async () => {
    const store = new HarnessStore(await tempDir());
    expect(await store.readLog()).toEqual([]);
    const ts = "2026-01-02T03:04:05.000Z";
    await store.appendLog({ ts, type: "init", version: 1, mode: "learn" });
    await store.appendLog({ ts, type: "transition", from: "INIT", to: "SPEC", chunkId: null });
    expect(await store.readLog()).toEqual([
      { ts, type: "init", version: 1, mode: "learn" },
      { ts, type: "transition", from: "INIT", to: "SPEC", chunkId: null },
    ]);
  });

  it("refuses to append an invalid event", async () => {
    const store = new HarnessStore(await tempDir());
    const bad: unknown = { ts: "yesterday", type: "init", version: 1, mode: "learn" };
    await expect(store.appendLog(bad as LogEvent)).rejects.toThrow(/log\.jsonl is invalid/);
  });

  it("points at the bad log line, counting blank lines and tolerating CRLF", async () => {
    const good = JSON.stringify({ ts: "2026-01-02T03:04:05.000Z", type: "init", version: 1, mode: "learn" });
    const store = await storeWithFile("log.jsonl", `${good}\r\n\r\n${good}\r\n{"type":"bogus"}\r\n`);
    await expect(store.readLog()).rejects.toThrow(/log\.jsonl line 4 is invalid/);
  });

  it("skips a last log line that a crash cut short, but not a bad line before it", async () => {
    const ts = "2026-01-02T03:04:05.000Z";
    const good = JSON.stringify({ ts, type: "init", version: 1, mode: "learn" });
    const cutShort = await storeWithFile("log.jsonl", `${good}\n{"ts":"2026-01-02T03:0`);
    expect(await cutShort.readLog()).toEqual([{ ts, type: "init", version: 1, mode: "learn" }]);

    const broken = await storeWithFile("log.jsonl", `{"ts":"2026-01-02T03:0\n${good}\n`);
    await expect(broken.readLog()).rejects.toThrow(/log\.jsonl line 1 is invalid/);
  });

  it("tells whether a file exists, and reads a chunk only once it is written", async () => {
    const store = await storeWithFile("conventions.md", "");
    expect(await store.has("conventions.md")).toBe(true);
    expect(await store.has("chunks/001/chunk.json")).toBe(false);
    expect(await store.tryReadChunk("001")).toBeUndefined();
  });
});
