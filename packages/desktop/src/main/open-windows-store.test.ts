import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenWindowsStore } from "./open-windows-store.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function storeFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-open-windows-"));
  dirs.push(dir);
  return join(dir, "data", "open-windows.json");
}

describe("OpenWindowsStore", () => {
  it("starts with nothing open before anything was saved", async () => {
    const onInvalid = vi.fn();
    await expect(new OpenWindowsStore(await storeFile(), onInvalid).read()).resolves.toEqual([]);
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it("keeps the last list saved, even when saves overlap", async () => {
    const file = await storeFile();
    const store = new OpenWindowsStore(file, vi.fn());

    void store.save(["/work/a"]);
    void store.save(["/work/a", "/work/b"]);
    await store.save(["/work/b"]);

    await expect(new OpenWindowsStore(file, vi.fn()).read()).resolves.toEqual(["/work/b"]);
  });

  it("starts with nothing open, and says why, when the file is broken", async () => {
    const file = await storeFile();
    const store = new OpenWindowsStore(file, vi.fn());
    await store.save([]);
    const onInvalid = vi.fn();

    for (const text of ["{not json", JSON.stringify({ projects: [3] }), JSON.stringify(["/work/a"])]) {
      await writeFile(file, text);
      await expect(new OpenWindowsStore(file, onInvalid).read()).resolves.toEqual([]);
    }

    expect(onInvalid).toHaveBeenCalledTimes(3);
    expect(onInvalid).toHaveBeenLastCalledWith(expect.stringContaining("not a valid list of open projects"));
  });

  it("reports a save that fails instead of throwing, and saves again afterwards", async () => {
    const file = await storeFile();
    const onInvalid = vi.fn();
    // A folder where the file should go makes the save fail.
    const folder = join(file, "..", "in-the-way");
    await mkdir(folder, { recursive: true });
    const blocked = new OpenWindowsStore(folder, onInvalid);

    await expect(blocked.save(["/work/a"])).resolves.toBeUndefined();
    expect(onInvalid).toHaveBeenCalledWith(expect.stringContaining("Couldn't save the open projects"));

    const store = new OpenWindowsStore(file, onInvalid);
    await store.save(["/work/a"]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ projects: ["/work/a"] });
  });
});
