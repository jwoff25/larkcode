#!/usr/bin/env node
// One-command install from a clone: `node scripts/install.mjs`. Builds LarkCode, puts `larkcode` on your PATH, and
// offers to add the Claude Code plugin. Safe to run again (after a `git pull`, say). See `--help`.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  defaultBinDir,
  isOnPath,
  launcherFor,
  legacyLauncherToRemove,
  nodeProblem,
  parseInstallArgs,
  pathSetupFor,
  USAGE,
  withDirOnPath,
} from "./install-lib.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = join(REPO_ROOT, "packages", "cli", "dist", "index.js");
const isWindows = process.platform === "win32";
const isTerminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);

/** A file's text, or undefined when there is no such file. */
function readTextIfExists(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Prints a step heading. */
function step(text) {
  console.log(`\n==> ${text}`);
}

/** Stops with a message the user can act on. */
function fail(message) {
  console.error(`\nLarkCode install stopped: ${message}`);
  process.exit(1);
}

/**
 * Runs a program with the output shown, and returns whether it succeeded. On Windows, corepack and claude are .cmd
 * shims, which only start through the shell; every argument here is a constant or a path we built, never user input.
 */
function run(program, args, options = {}) {
  // With a shell, Node joins the arguments with spaces, so quote any that contain one (a path under "John Smith").
  const shellArgs = isWindows ? args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)) : args;
  const result = spawnSync(program, shellArgs, { stdio: "inherit", cwd: REPO_ROOT, shell: isWindows, ...options });
  return result.status === 0;
}

/** Whether a program can be started at all. */
function canRun(program, args = ["--version"], env = process.env) {
  const result = spawnSync(program, args, { stdio: "ignore", shell: isWindows, env });
  return result.status === 0;
}

/** Asks a yes/no question; Enter means yes. Without a terminal, the answer is `fallback`. */
async function confirm(question, { yes, fallback }) {
  if (yes) return true;
  if (!isTerminal) return fallback;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} [Y/n] `);
    return !/^\s*n(o)?\s*$/i.test(answer);
  } finally {
    rl.close();
  }
}

async function main() {
  let options;
  try {
    options = parseInstallArgs(process.argv.slice(2));
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }

  step("Checking what LarkCode needs");
  const nodeIssue = nodeProblem(process.versions.node);
  if (nodeIssue) fail(nodeIssue);
  console.log(`Node ${process.versions.node}`);
  if (!canRun("git")) {
    fail(
      isWindows || process.platform !== "darwin"
        ? "git isn't installed. Install it from https://git-scm.com, then run this again."
        : 'git isn\'t installed. Run "xcode-select --install", then run this again.',
    );
  }
  console.log("git found");

  if (!options.skipBuild) {
    if (!canRun("corepack")) {
      fail('corepack (which provides pnpm) is missing. Run "npm install -g corepack", then run this again.');
    }
    // COREPACK_ENABLE_DOWNLOAD_PROMPT=0: fetch the pnpm version package.json pins without asking first.
    const env = pnpmOnPath({ ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" });
    step("Installing dependencies (pnpm, through corepack)");
    if (!run("corepack", ["pnpm", "install", "--frozen-lockfile"], { env })) {
      fail("installing dependencies failed (see the output above).");
    }
    step("Building LarkCode");
    if (!run("corepack", ["pnpm", "build"], { env })) fail("the build failed (see the output above).");
  }
  if (!existsSync(CLI_PATH)) fail(`${CLI_PATH} is missing. Run this again without --skip-build.`);

  step("Installing the larkcode command");
  const home = homedir();
  const binDir = resolve(options.binDir ?? defaultBinDir(process.platform, process.env, home));
  const launcher = launcherFor({ platform: process.platform, cliPath: CLI_PATH, nodePath: process.execPath });
  const launcherPath = join(binDir, launcher.fileName);
  mkdirSync(binDir, { recursive: true });
  writeFileSync(launcherPath, launcher.contents);
  if (!isWindows) chmodSync(launcherPath, 0o755);
  console.log(`Wrote ${launcherPath}`);
  const legacy = legacyLauncherToRemove(process.platform, (name) => readTextIfExists(join(binDir, name)));
  if (legacy !== undefined) {
    rmSync(join(binDir, legacy), { force: true });
    console.log(`Removed the old ${join(binDir, legacy)} (the command is called larkcode now)`);
  }

  const isNewOnPath = await ensureOnPath(binDir, home, options);

  const envWithBin = isOnPath(binDir, process.env, process.platform)
    ? process.env
    : withDirOnPath(process.env, binDir, process.platform);
  await installPlugin(options, envWithBin);

  step("Checking the setup");
  spawnSync(process.execPath, [CLI_PATH, "doctor"], {
    stdio: "inherit",
    cwd: home,
    env: envWithBin,
  });

  console.log(`
LarkCode is installed.${isNewOnPath ? " Open a new terminal (or run the line above) so larkcode is on your PATH." : ""}

Next:
  larkcode keys set anthropic        save your API key once (or openai, deepseek, qwen, ...; Ollama needs none)
  cd ~/my-project && larkcode init   set LarkCode up in a project; it picks the models
  larkcode spec "what to build"      and off you go

The desktop app: "pnpm desktop" runs it from here, "pnpm dist" builds an installer.${
    pnpmIsGlobal || options.skipBuild
      ? ""
      : ' Both need pnpm on your PATH: run "corepack enable pnpm" first (with sudo if it says permission denied).'
  }`);
}

/** Whether `corepack enable pnpm` worked (or pnpm was there already), so plain `pnpm` works in a new terminal. */
let pnpmIsGlobal = true;

/**
 * Returns `env` with pnpm reachable by name. `corepack pnpm build` alone isn't enough: Turborepo looks pnpm up on PATH
 * and stops with "Unable to find package manager binary" when it isn't there. Tries `corepack enable pnpm` (which also
 * fixes later `pnpm desktop` runs), and when that can't write to Node's folder, puts a pnpm shim on PATH for this run.
 */
function pnpmOnPath(env) {
  if (canRun("pnpm", ["--version"], env)) return env;
  step("Putting pnpm on your PATH (corepack enable pnpm)");
  if (run("corepack", ["enable", "pnpm"], { env }) && canRun("pnpm", ["--version"], env)) {
    console.log("pnpm is now on your PATH.");
    return env;
  }
  const shimDir = mkdtempSync(join(tmpdir(), "larkcode-pnpm-"));
  if (!run("corepack", ["enable", "--install-directory", shimDir, "pnpm"], { env })) {
    fail("pnpm isn't on your PATH and corepack couldn't add it. Run \"corepack enable pnpm\", then run this again.");
  }
  pnpmIsGlobal = false;
  console.log(`corepack couldn't write to Node's folder, so this run uses a pnpm shim in ${shimDir}.`);
  return withDirOnPath(env, shimDir, process.platform);
}

/** Makes sure `binDir` is on PATH, adding it to the shell's start-up file with the user's yes. Returns true if added. */
async function ensureOnPath(binDir, home, options) {
  if (isOnPath(binDir, process.env, process.platform)) {
    console.log(`${binDir} is already on your PATH.`);
    return false;
  }
  if (isWindows) {
    console.log(
      `${binDir} isn't on your PATH. Add it in Settings > System > About > Advanced system settings > Environment ` +
        "Variables (your user's Path), then open a new terminal.",
    );
    return false;
  }
  const setup = pathSetupFor({ shell: process.env.SHELL, platform: process.platform, home, binDir });
  if (!setup) {
    console.log(`${binDir} isn't on your PATH. Add it in your shell's start-up file, then open a new terminal.`);
    return false;
  }
  const current = existsSync(setup.file) ? readFileSync(setup.file, "utf8") : "";
  if (current.includes(setup.line)) {
    console.log(`${setup.file} already adds ${binDir} to PATH; open a new terminal to pick it up.`);
    return true;
  }
  if (!(await confirm(`Add ${binDir} to your PATH in ${setup.file}?`, { yes: options.yes, fallback: false }))) {
    console.log(`Skipped. To use larkcode by name, add this line to ${setup.file}:\n  ${setup.line}`);
    return false;
  }
  mkdirSync(dirname(setup.file), { recursive: true });
  appendFileSync(setup.file, `${current === "" || current.endsWith("\n") ? "" : "\n"}${setup.line}\n`);
  console.log(`Added to ${setup.file}:\n  ${setup.line}`);
  return true;
}

/** Adds the repo's plugin marketplace to Claude Code and installs the plugin, when Claude Code is there. */
async function installPlugin(options, env) {
  if (options.plugin === false) return;
  if (!canRun("claude")) {
    if (options.plugin) fail("Claude Code (claude) isn't on your PATH, so the plugin can't be installed.");
    return;
  }
  step("The Claude Code plugin");
  const question = "Claude Code is installed. Add the LarkCode plugin (/lc-* commands and the chunk hook)?";
  if (!(await confirm(question, { yes: options.yes || options.plugin === true, fallback: false }))) {
    console.log("Skipped. Run this again with --plugin to add it later.");
    return;
  }
  // Both steps are safe to repeat: adding a known marketplace refreshes it, installing again is a no-op.
  const added = run("claude", ["plugin", "marketplace", "add", REPO_ROOT], { env });
  if (!added || !run("claude", ["plugin", "install", "larkcode@larkcode"], { env })) {
    console.log("The plugin didn't install (see above). Inside Claude Code you can run:");
    console.log(`  /plugin marketplace add ${REPO_ROOT}\n  /plugin install larkcode@larkcode`);
    return;
  }
  run("claude", ["plugin", "marketplace", "update", "larkcode"], { env, stdio: "ignore" });
  // An install that is already there keeps its old copy; refresh it so renamed commands and hooks take effect.
  run("claude", ["plugin", "update", "larkcode@larkcode"], { env, stdio: "ignore" });
  console.log("Installed. Restart Claude Code (or run /reload-plugins) and type /lc to see the commands.");
}

await main();
