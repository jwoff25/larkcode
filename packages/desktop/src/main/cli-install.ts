import { appendFile, chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hasErrorCode } from "@larkcode/core";
import { t } from "@larkcode/i18n";

type Env = Readonly<Record<string, string | undefined>>;

/** Where the app runs from: its executable and the bundled CLI script (`out/main/cli.js` in the app). */
export interface AppPaths {
  platform: NodeJS.Platform;
  /** The app's executable (`process.execPath`), which runs the CLI in Node mode. */
  execPath: string;
  /** The bundled CLI script. */
  cliScript: string;
}

/**
 * Where Install Command Line Tool… puts `larkcode`: a per-user folder that needs no admin rights. The repo's
 * installer (scripts/install-lib.mjs) uses the same folders, so either one replaces the other's launcher.
 */
export function cliBinDir(platform: NodeJS.Platform, env: Env, home: string): string {
  if (platform === "win32") return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "LarkCode", "bin");
  return join(home, ".local", "bin");
}

/** The launcher script that runs the app's bundled CLI with the app's executable in Node mode. */
export function cliLauncher({ platform, execPath, cliScript }: AppPaths): { fileName: string; contents: string } {
  if (platform === "win32") {
    return {
      fileName: "larkcode.cmd",
      contents: ["@echo off", "setlocal", "set ELECTRON_RUN_AS_NODE=1", `"${execPath}" "${cliScript}" %*`, ""].join(
        "\r\n",
      ),
    };
  }
  return {
    fileName: "larkcode",
    contents: [
      "#!/bin/sh",
      "# The LarkCode command line, from the LarkCode app. If you move the app, choose Install Command Line Tool… again.",
      `ELECTRON_RUN_AS_NODE=1 exec ${shellQuote(execPath)} ${shellQuote(cliScript)} "$@"`,
      "",
    ].join("\n"),
  };
}

/**
 * Why the launcher can't point at where the app runs from now, or undefined when it can. A Mac app opened straight from
 * its disk image, or from Downloads before it was moved (App Translocation), runs from a path that goes away.
 */
export function appLocationProblem(platform: NodeJS.Platform, execPath: string): string | undefined {
  if (platform !== "darwin") return undefined;
  if (execPath.startsWith("/Volumes/") || execPath.includes("/AppTranslocation/")) {
    return t`Move LarkCode to your Applications folder and open it from there, then choose Install Command Line Tool… again.`;
  }
  return undefined;
}

/** Text only our launchers contain: the repo's built CLI, or this app's bundled one run in Node mode. */
const LEGACY_LAUNCHER_PATTERN = /packages[\\/]cli[\\/]dist[\\/]index\.js|ELECTRON_RUN_AS_NODE=1/;

/**
 * Writes the launcher into `binDir` (made if needed) and returns its path. A launcher left there under the command's
 * old name (`stepwise`) is removed, but only if this app or the repo's installer wrote it.
 */
export async function installCliLauncher(paths: AppPaths, binDir: string): Promise<string> {
  const launcher = cliLauncher(paths);
  const target = join(binDir, launcher.fileName);
  await mkdir(binDir, { recursive: true });
  await writeFile(target, launcher.contents, "utf8");
  if (paths.platform !== "win32") await chmod(target, 0o755);
  await removeLegacyLauncher(paths.platform, binDir);
  return target;
}

async function removeLegacyLauncher(platform: NodeJS.Platform, binDir: string): Promise<void> {
  const legacy = join(binDir, platform === "win32" ? "stepwise.cmd" : "stepwise");
  let contents: string;
  try {
    contents = await readFile(legacy, "utf8");
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return;
    throw err;
  }
  if (LEGACY_LAUNCHER_PATTERN.test(contents)) await rm(legacy, { force: true });
}

/**
 * The line that puts `binDir` on PATH for the user's shell, and the start-up file it goes in; undefined on Windows.
 * An app started from the Dock doesn't see the terminal's PATH, so it can't tell whether this is needed: the user
 * decides. Matches what scripts/install-lib.mjs writes, so adding it twice is noticed.
 */
export function pathSetup(options: {
  platform: NodeJS.Platform;
  shell: string | undefined;
  home: string;
  binDir: string;
}): { file: string; line: string } | undefined {
  const { platform, home, binDir } = options;
  if (platform === "win32") return undefined;
  // A Mac's default shell is zsh; an app started from the Dock may not have SHELL set.
  const name = (options.shell ?? (platform === "darwin" ? "/bin/zsh" : "/bin/bash")).split("/").pop();
  const dir = binDir.startsWith(`${home}/`) ? `$HOME${binDir.slice(home.length)}` : binDir;
  const exportLine = `export PATH="${dir}:$PATH"  # added by the LarkCode installer`;
  switch (name) {
    case "zsh":
      return { file: join(home, ".zshrc"), line: exportLine };
    case "bash":
      return { file: join(home, platform === "darwin" ? ".bash_profile" : ".bashrc"), line: exportLine };
    case "fish":
      return {
        file: join(home, ".config", "fish", "config.fish"),
        line: `fish_add_path ${shellQuote(binDir)}  # added by the LarkCode installer`,
      };
    default:
      return undefined;
  }
}

/** Appends `line` to `file` unless it is already there; returns false when it was. */
export async function addLineOnce(file: string, line: string): Promise<boolean> {
  let current = "";
  try {
    current = await readFile(file, "utf8");
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) throw err;
  }
  if (current.split(/\r?\n/).includes(line)) return false;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${current === "" || current.endsWith("\n") ? "" : "\n"}${line}\n`, "utf8");
  return true;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
