import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultBinDir,
  isOnPath,
  launcherFor,
  legacyLauncherToRemove,
  nodeProblem,
  parseInstallArgs,
  pathSetupFor,
  shellQuote,
  withDirOnPath,
} from "./install-lib.mjs";

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe("parseInstallArgs", () => {
  it("defaults to asking about everything", () => {
    expect(parseInstallArgs([])).toEqual({ yes: false, skipBuild: false, help: false });
  });

  it("reads every option", () => {
    expect(parseInstallArgs(["--bin-dir", "/opt/bin", "--no-plugin", "-y", "--skip-build", "-h"])).toEqual({
      binDir: "/opt/bin",
      plugin: false,
      yes: true,
      skipBuild: true,
      help: true,
    });
    expect(parseInstallArgs(["--plugin"]).plugin).toBe(true);
  });

  it("refuses unknown options and a missing folder", () => {
    expect(() => parseInstallArgs(["--frobnicate"])).toThrow(/Unknown option: --frobnicate/);
    expect(() => parseInstallArgs(["--bin-dir"])).toThrow(/--bin-dir needs a folder/);
    expect(() => parseInstallArgs(["--bin-dir", "--yes"])).toThrow(/--bin-dir needs a folder/);
  });
});

describe("nodeProblem", () => {
  it("accepts Node 22 and newer, and explains how to upgrade older ones", () => {
    expect(nodeProblem("22.0.0")).toBeUndefined();
    expect(nodeProblem("24.3.1")).toBeUndefined();
    expect(nodeProblem("20.18.0")).toMatch(/needs Node 22 or newer, and this is Node 20\.18\.0.*nvm install 22/);
  });
});

describe("defaultBinDir", () => {
  it("is a per-user folder", () => {
    expect(defaultBinDir("darwin", {}, "/Users/ada")).toBe(join("/Users/ada", ".local", "bin"));
    expect(defaultBinDir("win32", { LOCALAPPDATA: "C:\\L" }, "C:\\U")).toBe(join("C:\\L", "LarkCode", "bin"));
  });
});

describe("launcherFor", () => {
  it.skipIf(process.platform === "win32")("writes a shell script that runs the CLI with its arguments", () => {
    const dir = mkdtempSync(join(tmpdir(), "larkcode-launcher-"));
    dirs.push(dir);
    const cli = join(dir, "it's cli.js");
    writeFileSync(cli, "console.log(JSON.stringify(process.argv.slice(2)));\n");
    const launcher = launcherFor({ platform: "linux", cliPath: cli, nodePath: process.execPath });
    const path = join(dir, launcher.fileName);
    writeFileSync(path, launcher.contents);
    chmodSync(path, 0o755);

    expect(launcher.fileName).toBe("larkcode");
    const out = execFileSync(path, ["spec", "a b", "--x"], { encoding: "utf8" });
    expect(JSON.parse(out)).toEqual(["spec", "a b", "--x"]);
  });

  it.skipIf(process.platform === "win32")("falls back to the installer's Node when none is on PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "larkcode-launcher-"));
    dirs.push(dir);
    const cli = join(dir, "cli.js");
    writeFileSync(cli, 'console.log("ran");\n');
    const launcher = launcherFor({ platform: "linux", cliPath: cli, nodePath: process.execPath });
    const path = join(dir, launcher.fileName);
    writeFileSync(path, launcher.contents);
    chmodSync(path, 0o755);

    expect(execFileSync("/bin/sh", [path], { encoding: "utf8", env: { PATH: "/nonexistent" } })).toBe("ran\n");
  });

  it("writes a .cmd file on Windows", () => {
    const launcher = launcherFor({ platform: "win32", cliPath: "C:\\L\\cli.js", nodePath: "C:\\node\\node.exe" });
    expect(launcher.fileName).toBe("larkcode.cmd");
    expect(launcher.contents).toContain('node "C:\\L\\cli.js" %*');
    expect(launcher.contents).toContain('"C:\\node\\node.exe" "C:\\L\\cli.js" %*');
  });
});

describe("legacyLauncherToRemove", () => {
  const files = (/** @type {Record<string, string>} */ map) => (/** @type {string} */ name) => map[name];

  it("names the old stepwise launcher when this installer or the desktop app wrote it", () => {
    const repo = launcherFor({ platform: "linux", cliPath: "/r/packages/cli/dist/index.js", nodePath: "/n" });
    expect(legacyLauncherToRemove("linux", files({ stepwise: repo.contents }))).toBe("stepwise");
    const app = "#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '/A/LarkCode' '/A/cli.js' \"$@\"\n";
    expect(legacyLauncherToRemove("darwin", files({ stepwise: app }))).toBe("stepwise");
    const win = launcherFor({ platform: "win32", cliPath: "C:\\r\\packages\\cli\\dist\\index.js", nodePath: "n" });
    expect(legacyLauncherToRemove("win32", files({ "stepwise.cmd": win.contents }))).toBe("stepwise.cmd");
  });

  it("leaves a missing launcher, or another program called stepwise, alone", () => {
    expect(legacyLauncherToRemove("linux", files({}))).toBeUndefined();
    expect(legacyLauncherToRemove("linux", files({ stepwise: "#!/bin/sh\necho someone else's\n" }))).toBeUndefined();
  });
});

describe("isOnPath", () => {
  it("matches a PATH entry, ignoring a trailing slash", () => {
    expect(isOnPath("/home/u/.local/bin", { PATH: "/usr/bin:/home/u/.local/bin/" }, "linux")).toBe(true);
    expect(isOnPath("/home/u/.local/bin", { PATH: "/usr/bin" }, "linux")).toBe(false);
    expect(isOnPath("/home/u/.local/bin", {}, "linux")).toBe(false);
  });

  it("ignores case on Windows", () => {
    expect(isOnPath("C:\\Users\\U\\Bin", { Path: "C:\\Windows;c:\\users\\u\\bin\\" }, "win32")).toBe(true);
  });
});

describe("pathSetupFor", () => {
  const home = "/Users/ada";
  const binDir = "/Users/ada/.local/bin";

  it("adds an export line to the shell's start-up file", () => {
    expect(pathSetupFor({ shell: "/bin/zsh", platform: "darwin", home, binDir })).toEqual({
      file: join(home, ".zshrc"),
      line: 'export PATH="$HOME/.local/bin:$PATH"  # added by the LarkCode installer',
    });
    expect(pathSetupFor({ shell: "/bin/bash", platform: "darwin", home, binDir })?.file).toBe(
      join(home, ".bash_profile"),
    );
    expect(pathSetupFor({ shell: "/usr/bin/bash", platform: "linux", home, binDir })?.file).toBe(join(home, ".bashrc"));
    expect(pathSetupFor({ shell: "/usr/bin/fish", platform: "linux", home, binDir })?.line).toBe(
      "fish_add_path '/Users/ada/.local/bin'  # added by the LarkCode installer",
    );
  });

  it("keeps a folder outside home as it is, and gives up on unknown shells and Windows", () => {
    expect(pathSetupFor({ shell: "/bin/zsh", platform: "linux", home, binDir: "/opt/bin" })?.line).toMatch(
      /^export PATH="\/opt\/bin:\$PATH"/,
    );
    expect(pathSetupFor({ shell: "/bin/tcsh", platform: "linux", home, binDir })).toBeUndefined();
    expect(pathSetupFor({ shell: undefined, platform: "linux", home, binDir })).toBeUndefined();
    expect(pathSetupFor({ shell: "/bin/zsh", platform: "win32", home, binDir })).toBeUndefined();
  });
});

describe("shellQuote", () => {
  it("quotes for a POSIX shell, including single quotes", () => {
    expect(shellQuote("/a b/it's")).toBe("'/a b/it'\\''s'");
  });
});

describe("withDirOnPath", () => {
  it("puts the folder first on PATH without changing the input", () => {
    const env = { PATH: "/usr/bin", HOME: "/home/u" };
    expect(withDirOnPath(env, "/tmp/shim", "linux")).toEqual({ PATH: "/tmp/shim:/usr/bin", HOME: "/home/u" });
    expect(env.PATH).toBe("/usr/bin");
    expect(withDirOnPath({}, "/tmp/shim", "linux")).toEqual({ PATH: "/tmp/shim" });
  });

  it("keeps the Windows spelling of Path", () => {
    expect(withDirOnPath({ Path: "C:\\Windows" }, "C:\\shim", "win32")).toEqual({ Path: "C:\\shim;C:\\Windows" });
    expect(withDirOnPath({}, "C:\\shim", "win32")).toEqual({ Path: "C:\\shim" });
  });
});
