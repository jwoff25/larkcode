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
    const { io, out, err } = await harness();
    expect(await run(["init", "--mode", "pro"], io)).toBe(0);
    expect(out[0]).toBe(`Initialized a git repository in ${io.cwd}`);
    expect(out[1]).toBe("Created .harness/ (mode: pro)");
    expect(out[2]).toMatch(/^Initial checkpoint [0-9a-f]{12} at refs\/stepwise\/checkpoints\/init$/);
    expect(err).toEqual([]);
    expect((await new HarnessStore(io.cwd).readConfig()).mode).toBe("pro");
  });

  it("defaults to learn mode", async () => {
    const { io } = await harness();
    expect(await run(["init"], io)).toBe(0);
    expect((await new HarnessStore(io.cwd).readConfig()).mode).toBe("learn");
  });

  it("init accepts a target path and shows it relative to the cwd", async () => {
    const { io, out } = await harness();
    expect(await run(["init", "sub/project"], io)).toBe(0);
    expect(out).toContain(`Created ${join("sub", "project", ".harness")}/ (mode: learn)`);
    expect(await new HarnessStore(join(io.cwd, "sub/project")).exists()).toBe(true);
  });

  it("prints a clean error when .harness/ exists, then --force works", async () => {
    const { io, err } = await harness();
    await run(["init"], io);
    expect(await run(["init"], io)).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(/^stepwise: \.harness\/ already exists in .*\. Use --force to start over\.$/);
    expect(await run(["init", "--force"], io)).toBe(0);
  });

  it.each([
    [["init", "--mode", "yolo"], /--mode must be one of learn, pro, custom/],
    [["init", "--nope"], /^stepwise: Unknown option '--nope'/],
    [["init", "a", "b"], /init takes at most one path/],
  ])("rejects %j without creating anything", async (argv, message) => {
    const { io, err } = await harness();
    expect(await run(argv, io)).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(message);
    expect(await new HarnessStore(io.cwd).exists()).toBe(false);
  });

  it("prints help with the product name, exiting 0 when asked and 1 with no command", async () => {
    const { io, out } = await harness();
    expect(await run(["--help"], io)).toBe(0);
    expect(await run([], io)).toBe(1);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^LarkCode: .*\n\nUsage: stepwise <command>/);
    expect(out[1]).toBe(out[0]);
  });

  it("prints the version and rejects unknown commands", async () => {
    const { io, out, err } = await harness();
    expect(await run(["--version"], io, "1.2.3")).toBe(0);
    expect(out).toEqual(["1.2.3"]);
    expect(await run(["frobnicate"], io)).toBe(1);
    expect(err[0]).toMatch(/^Unknown command: frobnicate/);
  });
});
