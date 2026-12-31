import { chmodSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureExecutable, lazyNodePtySpawn, spawnHelperPaths } from "./pty-loader.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const isWindows = process.platform === "win32";

describe("node-pty's macOS helper", () => {
  it("is looked for in the prebuilt and compiled folders, outside the asar archive", () => {
    const resources = join("/Apps", "LarkCode.app", "Contents", "Resources");
    const unpacked = join(resources, "app.asar.unpacked", "node_modules", "node-pty");
    expect(spawnHelperPaths(join(resources, "app.asar", "node_modules", "node-pty"), "darwin", "arm64")).toEqual([
      join(unpacked, "prebuilds", "darwin-arm64", "spawn-helper"),
      join(unpacked, "build", "Release", "spawn-helper"),
    ]);
    expect(spawnHelperPaths("/repo/node_modules/node-pty", "linux", "x64")).toEqual([]);
  });

  it.skipIf(isWindows)("is made executable when it was installed without the execute bit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "larkcode-pty-"));
    dirs.push(dir);
    const helper = join(dir, "spawn-helper");
    writeFileSync(helper, "#!/bin/sh\n");
    chmodSync(helper, 0o644);

    ensureExecutable(helper);
    ensureExecutable(join(dir, "missing"));

    expect(statSync(helper).mode & 0o111).toBe(0o111);
  });
});

describe("the real node-pty", () => {
  it.skipIf(isWindows)("runs a command in a pseudo-terminal", async () => {
    const spawn = lazyNodePtySpawn({ platform: process.platform, arch: process.arch, onProblem: vi.fn() });
    const pty = spawn("/bin/sh", ["-c", "printf 'cols=%s' \"$(stty size </dev/tty | cut -d' ' -f2)\""], {
      name: "xterm-256color",
      cwd: tmpdir(),
      cols: 77,
      rows: 20,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color" },
    });
    let output = "";
    pty.onData((data) => {
      output += data;
    });
    const exitCode = await new Promise<number>((resolve) => pty.onExit(({ exitCode: code }) => resolve(code)));

    expect(exitCode).toBe(0);
    await vi.waitFor(() => expect(output).toContain("cols=77"));
  });
});
