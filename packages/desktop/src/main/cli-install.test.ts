import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addLineOnce,
  appLocationProblem,
  cliBinDir,
  cliLauncher,
  installCliLauncher,
  pathSetup,
} from "./cli-install.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-cli-install-"));
  dirs.push(dir);
  return dir;
}

describe("cliBinDir", () => {
  it("is the same per-user folder the repo's installer uses", () => {
    expect(cliBinDir("darwin", {}, "/Users/ada")).toBe(join("/Users/ada", ".local", "bin"));
    expect(cliBinDir("win32", { LOCALAPPDATA: "C:\\L" }, "C:\\U")).toBe(join("C:\\L", "LarkCode", "bin"));
  });
});

describe("cliLauncher", () => {
  it("runs the bundled CLI with the app's executable in Node mode on Windows", () => {
    const launcher = cliLauncher({ platform: "win32", execPath: "C:\\P\\LarkCode.exe", cliScript: "C:\\P\\cli.js" });
    expect(launcher).toEqual({
      fileName: "larkcode.cmd",
      contents: '@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"C:\\P\\LarkCode.exe" "C:\\P\\cli.js" %*\r\n',
    });
  });

  it.skipIf(process.platform === "win32")("writes a launcher that passes every argument through", async () => {
    const dir = await tempDir();
    const cliScript = join(dir, "it's here", "cli.js");
    await installCliLauncher({ platform: "linux", execPath: process.execPath, cliScript: join(dir, "x.js") }, dir);
    // Stand in for the app: Node runs a script that reports its arguments and the Node-mode switch.
    await writeFile(
      join(dir, "x.js"),
      "console.log(JSON.stringify([process.env.ELECTRON_RUN_AS_NODE, ...process.argv.slice(2)]));\n",
    );
    const target = join(dir, "larkcode");

    expect((await stat(target)).mode & 0o111).not.toBe(0);
    expect(JSON.parse(execFileSync(target, ["spec", "a b"], { encoding: "utf8" }))).toEqual(["1", "spec", "a b"]);
    expect(cliLauncher({ platform: "darwin", execPath: "/A/LarkCode", cliScript }).contents).toContain(
      `'${join(dir, "it'\\''s here", "cli.js")}'`,
    );
  });
});

describe("installCliLauncher and the old command name", () => {
  it("removes a stepwise launcher LarkCode wrote, but not someone else's", async () => {
    const paths = { platform: "linux" as const, execPath: "/A/LarkCode", cliScript: "/A/cli.js" };
    const ours = await tempDir();
    await writeFile(join(ours, "stepwise"), "#!/bin/sh\nexec node '/r/packages/cli/dist/index.js' \"$@\"\n");
    await installCliLauncher(paths, ours);
    await expect(stat(join(ours, "stepwise"))).rejects.toThrow(/ENOENT/);

    const theirs = await tempDir();
    await writeFile(join(theirs, "stepwise"), "#!/bin/sh\necho another tool\n");
    await installCliLauncher(paths, theirs);
    expect(await readFile(join(theirs, "stepwise"), "utf8")).toContain("another tool");
  });
});

describe("appLocationProblem", () => {
  it("refuses a Mac app that runs from its disk image or a translocated copy", () => {
    expect(appLocationProblem("darwin", "/Volumes/LarkCode 0.1.0/LarkCode.app/Contents/MacOS/LarkCode")).toMatch(
      /Move LarkCode to your Applications folder/,
    );
    expect(
      appLocationProblem(
        "darwin",
        "/private/var/folders/x/T/AppTranslocation/ABC/d/LarkCode.app/Contents/MacOS/LarkCode",
      ),
    ).toMatch(/Applications folder/);
    expect(appLocationProblem("darwin", "/Applications/LarkCode.app/Contents/MacOS/LarkCode")).toBeUndefined();
    expect(appLocationProblem("linux", "/Volumes/x/larkcode")).toBeUndefined();
  });
});

describe("pathSetup", () => {
  const home = "/Users/ada";
  const binDir = "/Users/ada/.local/bin";

  it("defaults to zsh on a Mac when the app doesn't know the shell", () => {
    expect(pathSetup({ platform: "darwin", shell: undefined, home, binDir })).toEqual({
      file: join(home, ".zshrc"),
      line: 'export PATH="$HOME/.local/bin:$PATH"  # added by the LarkCode installer',
    });
  });

  it("follows the user's shell, and has nothing to add on Windows", () => {
    expect(pathSetup({ platform: "linux", shell: "/bin/bash", home, binDir })?.file).toBe(join(home, ".bashrc"));
    expect(pathSetup({ platform: "darwin", shell: "/opt/homebrew/bin/fish", home, binDir })?.line).toMatch(
      /^fish_add_path /,
    );
    expect(pathSetup({ platform: "linux", shell: "/bin/tcsh", home, binDir })).toBeUndefined();
    expect(pathSetup({ platform: "win32", shell: undefined, home, binDir })).toBeUndefined();
  });
});

describe("addLineOnce", () => {
  it("adds the line on its own line, once", async () => {
    const file = join(await tempDir(), "sub", ".zshrc");
    expect(await addLineOnce(file, "export A=1")).toBe(true);
    await writeFile(file, `${await readFile(file, "utf8")}alias x=y`);
    expect(await addLineOnce(file, "export B=2")).toBe(true);
    expect(await addLineOnce(file, "export A=1")).toBe(false);
    expect(await readFile(file, "utf8")).toBe("export A=1\nalias x=y\nexport B=2\n");
  });
});
