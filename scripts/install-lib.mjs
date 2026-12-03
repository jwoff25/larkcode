// The decisions behind scripts/install.mjs, kept free of I/O so they can be tested. Plain JavaScript (with JSDoc
// types): the installer runs before anything is built, on any Node 22.
import { join, delimiter as posixOrHostDelimiter } from "node:path";

/** The oldest Node major version LarkCode runs on (`engines` in package.json). */
export const MIN_NODE_MAJOR = 22;

/**
 * The installer's options.
 * @typedef {{ binDir?: string; plugin?: boolean; yes: boolean; skipBuild: boolean; help: boolean }} InstallOptions
 */

export const USAGE = `Usage: node scripts/install.mjs [options]

Builds LarkCode, puts the larkcode command on your PATH and, if Claude Code is installed, adds the LarkCode plugin.
Run it again after pulling new commits.

Options:
  --bin-dir <dir>   Where to put the larkcode command (default: ~/.local/bin, or %LOCALAPPDATA%\\LarkCode\\bin)
  --plugin          Install the Claude Code plugin without asking
  --no-plugin       Don't install the Claude Code plugin
  --yes, -y         Answer yes to every question (add to PATH, install the plugin)
  --skip-build      Only (re)write the larkcode command and the plugin; don't install or build
  --help, -h        Show this help`;

/**
 * Parses the installer's arguments.
 * @param {readonly string[]} argv
 * @returns {InstallOptions}
 * @throws {Error} on an unknown option or a missing value
 */
export function parseInstallArgs(argv) {
  /** @type {InstallOptions} */
  const options = { yes: false, skipBuild: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--bin-dir": {
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("-")) throw new Error("--bin-dir needs a folder");
        options.binDir = value;
        i += 1;
        break;
      }
      case "--plugin":
        options.plugin = true;
        break;
      case "--no-plugin":
        options.plugin = false;
        break;
      case "--yes":
      case "-y":
        options.yes = true;
        break;
      case "--skip-build":
        options.skipBuild = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}\n\n${USAGE}`);
    }
  }
  return options;
}

/**
 * Why this Node can't run LarkCode, or undefined when it can.
 * @param {string} version such as "22.20.0" (process.versions.node)
 * @returns {string | undefined}
 */
export function nodeProblem(version) {
  const major = Number.parseInt(version, 10);
  if (major >= MIN_NODE_MAJOR) return undefined;
  return (
    `LarkCode needs Node ${MIN_NODE_MAJOR} or newer, and this is Node ${version}. Install it from https://nodejs.org ` +
    `(or run "nvm install ${MIN_NODE_MAJOR}"), then run this again.`
  );
}

/**
 * Where the larkcode command goes by default: a per-user folder that needs no admin rights.
 * @param {NodeJS.Platform} platform
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} home
 * @returns {string}
 */
export function defaultBinDir(platform, env, home) {
  if (platform === "win32") return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "LarkCode", "bin");
  return join(home, ".local", "bin");
}

/**
 * The larkcode launcher: a tiny script that runs the built CLI with Node. It prefers the `node` on PATH (so it follows
 * nvm), and falls back to the Node that ran the installer.
 * @param {{ platform: NodeJS.Platform; cliPath: string; nodePath: string }} options
 * @returns {{ fileName: string; contents: string }}
 */
export function launcherFor({ platform, cliPath, nodePath }) {
  if (platform === "win32") {
    return {
      fileName: "larkcode.cmd",
      contents: [
        "@echo off",
        `where node >nul 2>nul && (node "${cliPath}" %*) || ("${nodePath}" "${cliPath}" %*)`,
        "",
      ].join("\r\n"),
    };
  }
  return {
    fileName: "larkcode",
    contents: [
      "#!/bin/sh",
      "# The LarkCode command line, installed by scripts/install.mjs. Run that again to update it.",
      `NODE="$(command -v node || echo ${shellQuote(nodePath)})"`,
      `exec "$NODE" ${shellQuote(cliPath)} "$@"`,
      "",
    ].join("\n"),
  };
}

/**
 * The launcher older installs wrote, before the command was renamed from `stepwise` to `larkcode`, if it is one that
 * this installer or the desktop app wrote (so a different `stepwise` program is never touched).
 * @param {NodeJS.Platform} platform
 * @param {(fileName: string) => string | undefined} readLauncher returns a file's text in the bin folder, if it exists
 * @returns {string | undefined} the file name to remove
 */
export function legacyLauncherToRemove(platform, readLauncher) {
  const fileName = platform === "win32" ? "stepwise.cmd" : "stepwise";
  const contents = readLauncher(fileName);
  if (contents === undefined) return undefined;
  return LEGACY_LAUNCHER_PATTERN.test(contents) ? fileName : undefined;
}

/** Text only our launchers contain: the repo's built CLI, or the desktop app's bundled one run in Node mode. */
const LEGACY_LAUNCHER_PATTERN = /packages[\\/]cli[\\/]dist[\\/]index\.js|ELECTRON_RUN_AS_NODE=1/;

/**
 * Whether `dir` is one of the folders on PATH.
 * @param {string} dir
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {NodeJS.Platform} platform
 * @returns {boolean}
 */
export function isOnPath(dir, env, platform) {
  const separator = platform === "win32" ? ";" : posixOrHostDelimiter;
  const normalise = (/** @type {string} */ p) => {
    const trimmed = p.replace(/[\\/]+$/, "");
    return platform === "win32" ? trimmed.toLowerCase() : trimmed;
  };
  const wanted = normalise(dir);
  return (env.PATH ?? env.Path ?? "").split(separator).some((entry) => entry !== "" && normalise(entry) === wanted);
}

/**
 * A copy of `env` with `dir` first on PATH. On Windows the variable is usually spelled Path, and a child process given
 * both spellings may read either, so the existing spelling is kept.
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} dir
 * @param {NodeJS.Platform} platform
 * @returns {Record<string, string | undefined>}
 */
export function withDirOnPath(env, dir, platform) {
  const key =
    platform === "win32" ? (Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "Path") : "PATH";
  const current = env[key] ?? "";
  const separator = platform === "win32" ? ";" : posixOrHostDelimiter;
  return { ...env, [key]: current === "" ? dir : `${dir}${separator}${current}` };
}

/**
 * The shell start-up file to add the PATH line to, and the line itself, for the user's login shell; undefined for a
 * shell it doesn't know (the user is then told what to add).
 * @param {{ shell: string | undefined; platform: NodeJS.Platform; home: string; binDir: string }} options
 * @returns {{ file: string; line: string } | undefined}
 */
export function pathSetupFor({ shell, platform, home, binDir }) {
  if (platform === "win32") return undefined;
  const name = (shell ?? "").split("/").pop();
  const dir = binDir.startsWith(`${home}/`) ? `$HOME${binDir.slice(home.length)}` : binDir;
  const exportLine = `export PATH="${dir}:$PATH"  # added by the LarkCode installer`;
  switch (name) {
    case "zsh":
      return { file: join(home, ".zshrc"), line: exportLine };
    case "bash":
      // macOS Terminal starts login shells, which read .bash_profile; Linux terminals read .bashrc.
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

/**
 * Quotes a value for a POSIX shell script.
 * @param {string} value
 * @returns {string}
 */
export function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
