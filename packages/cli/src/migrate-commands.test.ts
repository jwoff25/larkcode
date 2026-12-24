import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore, initHarness } from "@larkcode/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Io, run } from "./cli.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-migrate-"));
  dirs.push(dir);
  return dir;
}

function capture(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { cwd, env: {}, out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io, out, err };
}

/** A project as older versions left it: its state in `.harness/` inside it. */
async function olderProject(): Promise<{ root: string; store: HarnessStore }> {
  const root = await folder();
  await initHarness(root, { mode: "pro" });
  const store = new HarnessStore(root);
  await cp(store.dir, join(root, ".harness"), { recursive: true });
  await rm(join(root, ".harness", "project.json"), { force: true });
  await rm(store.dir, { recursive: true, force: true });
  return { root, store };
}

describe("larkcode migrate", () => {
  it("moves every project named, and says which need nothing", async () => {
    const older = await olderProject();
    const plain = await folder();
    const { io, out, err } = capture(plain);

    expect(await run(["migrate", older.root, plain], io)).toBe(0);

    expect(err).toEqual([]);
    expect(out[0]).toBe(`${older.root}:`);
    expect(out[1]).toContain(older.store.dir);
    expect(out.at(-1)).toBe(`${plain}: LarkCode isn't set up here, so there is nothing to move.`);
    expect(await readdir(older.root)).not.toContain(".harness");
    expect((await older.store.readConfig()).mode).toBe("pro");
  });

  it("happens by itself the first time a command runs in the project", async () => {
    const { root, store } = await olderProject();
    const { io, out, err } = capture(root);

    expect(await run(["status"], io)).toBe(0);

    expect(err.join("\n")).toContain(store.dir);
    expect(out.join("\n")).toContain("Phase: SPEC");
    expect(await readdir(root)).not.toContain(".harness");
  });
});
