import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultConfig } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import { HarnessValidationError } from "./errors.js";
import { HarnessStore } from "./store.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("HarnessStore", () => {
  it("round-trips config", async () => {
    const store = new HarnessStore(await tempDir());
    expect(await store.exists()).toBe(false);
    await store.writeConfig(defaultConfig("pro"));
    expect(await store.exists()).toBe(true);
    expect(await store.readConfig()).toEqual(defaultConfig("pro"));
  });

  it("refuses to write an invalid file", async () => {
    const store = new HarnessStore(await tempDir());
    const bad = { ...defaultConfig(), mode: "yolo" } as unknown as ReturnType<typeof defaultConfig>;
    await expect(store.writeConfig(bad)).rejects.toBeInstanceOf(HarnessValidationError);
    expect(await store.exists()).toBe(false);
  });

  it("reports which file and field is invalid on read", async () => {
    const root = await tempDir();
    await mkdir(join(root, ".harness"));
    await writeFile(join(root, ".harness", "cursor.json"), JSON.stringify({ chunkId: null, phase: "NOPE" }));
    const err = await new HarnessStore(root).readCursor().catch((e) => e);
    expect(err).toBeInstanceOf(HarnessValidationError);
    expect(err.message).toMatch(/cursor\.json/);
    expect(err.message).toMatch(/phase/);
  });

  it("reports a missing or unparseable file", async () => {
    const root = await tempDir();
    await expect(new HarnessStore(root).readPlan()).rejects.toThrow(/plan\.json.*\n.*missing/);
    await mkdir(join(root, ".harness"));
    await writeFile(join(root, ".harness", "plan.json"), "{not json");
    await expect(new HarnessStore(root).readPlan()).rejects.toBeInstanceOf(HarnessValidationError);
  });

  it("appends and reads log events, pointing at the bad line", async () => {
    const root = await tempDir();
    const store = new HarnessStore(root);
    expect(await store.readLog()).toEqual([]);
    const ts = new Date().toISOString();
    await store.appendLog({ ts, type: "init", version: 1, mode: "learn" });
    await store.appendLog({ ts, type: "transition", from: "INIT", to: "SPEC", chunkId: null });
    expect((await store.readLog()).map((e) => e.type)).toEqual(["init", "transition"]);

    await writeFile(store.path("log.jsonl"), `${await store.readText("log.jsonl")}{"type":"bogus"}\n`);
    await expect(store.readLog()).rejects.toThrow(/line 3/);
  });
});
