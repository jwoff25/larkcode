import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@stepwise/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Io, run } from "./cli.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function harness(): Promise<{ io: Io; out: string[]; err: string[] }> {
  const cwd = await mkdtemp(join(tmpdir(), "stepwise-cli-"));
  dirs.push(cwd);
  const out: string[] = [];
  const err: string[] = [];
  return { io: { cwd, out: (l) => out.push(l), err: (l) => err.push(l) }, out, err };
}

describe("stepwise CLI", () => {
  it("init creates .harness/ in the current directory", async () => {
    const { io, out } = await harness();
    expect(await run(["init", "--mode", "pro"], io)).toBe(0);
    expect(out.join("\n")).toMatch(/Created \.harness\/ \(mode: pro\)/);
    expect(out.join("\n")).toMatch(/Initial checkpoint [0-9a-f]{12} at refs\/stepwise\/checkpoints\/init/);
    expect((await new HarnessStore(io.cwd).readConfig()).mode).toBe("pro");
  });

  it("init accepts a target path", async () => {
    const { io } = await harness();
    expect(await run(["init", "sub/project"], io)).toBe(0);
    expect(await new HarnessStore(join(io.cwd, "sub/project")).exists()).toBe(true);
  });

  it("prints a clean error when .harness/ exists, then --force works", async () => {
    const { io, err } = await harness();
    await run(["init"], io);
    expect(await run(["init"], io)).toBe(1);
    expect(err.join("\n")).toMatch(/already exists.*--force/);
    expect(await run(["init", "--force"], io)).toBe(0);
  });

  it("rejects a bad mode and unknown flags", async () => {
    const { io, err } = await harness();
    expect(await run(["init", "--mode", "yolo"], io)).toBe(1);
    expect(await run(["init", "--nope"], io)).toBe(1);
    expect(err).toHaveLength(2);
    expect(await new HarnessStore(io.cwd).exists()).toBe(false);
  });

  it("handles help, version and unknown commands", async () => {
    const { io, out, err } = await harness();
    expect(await run(["--help"], io)).toBe(0);
    expect(out[0]).toMatch(/Usage: stepwise/);
    expect(await run(["--version"], io, "1.2.3")).toBe(0);
    expect(out[1]).toBe("1.2.3");
    expect(await run(["frobnicate"], io)).toBe(1);
    expect(err[0]).toMatch(/Unknown command/);
  });
});
