import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Io, run } from "./cli.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

/** A project set up with `larkcode init`, and what the CLI printed. */
async function project() {
  const make = async () => {
    const dir = await mkdtemp(join(tmpdir(), "larkcode-recover-"));
    dirs.push(dir);
    return dir;
  };
  const [cwd, configDir] = await Promise.all([make(), make()]);
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    cwd,
    env: { PATH: process.env.PATH, LARKCODE_CONFIG_DIR: configDir },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  expect(await run(["init"], io)).toBe(0);
  out.length = 0;
  return { io, out, err, store: new HarnessStore(cwd) };
}

describe("larkcode recover", () => {
  it("says when nothing is broken", async () => {
    const { io, out } = await project();
    expect(await run(["recover"], io)).toBe(0);
    expect(out).toEqual(["LarkCode's files are fine; nothing to recover."]);
  });

  it("lists what is broken and the ways out, then repairs it", async () => {
    const { io, out, store } = await project();
    await writeFile(store.path("chat.json"), "{");

    expect(await run(["recover"], io)).toBe(1);
    expect(out[0]).toMatch(/^\.harness\/chat\.json .*\n {2}Repair sets it aside and starts it again\.$/);
    expect(out).toContain("  larkcode recover repair    Fix what can be fixed in place");
    expect(out.some((line) => line.includes("recover restore"))).toBe(false);

    out.length = 0;
    expect(await run(["recover", "repair"], io)).toBe(0);
    expect(out[0]).toBe("Repaired chat.json.");
    expect(await store.readChat()).toMatchObject({ turns: [] });
  });

  it("offers and runs a restore from a checkpoint when a file the session needs is broken", async () => {
    const { io, out, store } = await project();
    await writeFile(store.path("plan.json"), "");

    expect(await run(["recover"], io)).toBe(1);
    expect(out).toContainEqual(expect.stringMatching(/^ {2}larkcode recover restore .* checkpoint init \(/));

    out.length = 0;
    expect(await run(["recover", "restore"], io)).toBe(0);
    expect(await store.readPlan()).toEqual({ chunks: [] });
  });

  it("starts fresh with reset", async () => {
    const { io, store } = await project();
    expect(await run(["recover", "reset"], io)).toBe(0);
    expect(await store.exists()).toBe(false);
  });

  it("points larkcode doctor at recover when .harness/ is broken", async () => {
    const { io, out, store } = await project();
    await writeFile(store.path("cursor.json"), "[]");

    expect(await run(["doctor"], io)).toBe(1);
    expect(out).toContainEqual(expect.stringMatching(/^FAIL \.harness\/cursor\.json /));
    expect(out).toContain("     fix: larkcode recover   (shows the ways to repair, restore or start fresh)");
  });
});
