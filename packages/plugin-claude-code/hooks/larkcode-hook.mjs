#!/usr/bin/env node
// Runs `larkcode hook <event>` for Claude Code, passing the hook's JSON input through. Claude Code lets a tool call
// go ahead when its hook fails, so a missing or crashing `larkcode` would switch the chunk guard off without a word.
// This wrapper keeps that from happening inside a LarkCode project: it denies the write, or tells Claude at session
// start, instead. Outside a project it stays silent, so the plugin is harmless everywhere else.
// It has no dependencies, because an installed plugin is only these files.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

const EVENTS = { "pre-tool-use": "PreToolUse", "session-start": "SessionStart" };

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The `larkcode` executable on PATH, or undefined. On Windows, npm installs it as `larkcode.cmd`. */
function findLarkCode(env) {
  const extensions = process.platform === "win32" ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (dir === "") continue;
    for (const extension of extensions) {
      const candidate = join(dir, `larkcode${extension}`);
      if (isFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** The folder where LarkCode keeps a folder for each project, as its own `projectsDir` works it out. */
function projectsDir(env) {
  if (env.LARKCODE_CONFIG_DIR) return join(env.LARKCODE_CONFIG_DIR, "projects");
  return process.platform === "win32"
    ? join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "LarkCode", "projects")
    : join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "larkcode", "projects");
}

/** The hashes that end the names of the projects' folders, one for each project (see LarkCode's `projectStateDir`). */
function projectHashes(env) {
  try {
    return new Set(readdirSync(projectsDir(env)).map((name) => name.slice(name.lastIndexOf("-") + 1)));
  } catch {
    return new Set();
  }
}

/** The end of the name of the folder LarkCode would keep for a project at `dir`: a hash of its real path. */
function projectHash(dir) {
  let real = dir;
  try {
    real = realpathSync.native(dir);
  } catch {
    // It doesn't exist yet, so it is no project.
  }
  return createHash("sha256").update(real).digest("hex").slice(0, 16);
}

/**
 * The LarkCode project at or above `start`, as LarkCode's own `findHarnessRoot` looks: one it keeps a folder for, or
 * one from an older version, with a `.harness/` folder of its own.
 */
function findHarnessRoot(start) {
  const known = projectHashes(process.env);
  let dir = resolve(start);
  for (;;) {
    if (known.has(projectHash(dir)) || isDirectory(join(dir, ".harness"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The LarkCode project this hook call is about: the written file's, or the session folder's. */
function projectOf(input) {
  if (typeof input !== "object" || input === null || typeof input.cwd !== "string") return undefined;
  const toolInput = typeof input.tool_input === "object" && input.tool_input !== null ? input.tool_input : {};
  const target = toolInput.file_path ?? toolInput.notebook_path;
  return findHarnessRoot(typeof target === "string" ? dirname(resolve(input.cwd, target)) : input.cwd);
}

/** What to tell Claude Code when `larkcode` couldn't answer, for a hook call inside a LarkCode project. */
function fallback(event, root, problem) {
  const hint = `LarkCode's larkcode CLI ${problem}, so its hook couldn't check this LarkCode project (${root}).`;
  if (event === "pre-tool-use") {
    const reason = `${hint} Writes are blocked until it works again: ask the user to put larkcode on the PATH Claude Code runs with (see the plugin's README), then restart Claude Code.`;
    return {
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
    };
  }
  const additionalContext = `${hint} Tell the user to put larkcode on the PATH Claude Code runs with (see the LarkCode plugin's README) and restart Claude Code; until then the /lc-* commands fail and every file write is blocked.`;
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } };
}

/** The full path of cmd.exe. */
function windowsShell(env) {
  return env.ComSpec || `${env.SystemRoot || "C:\\Windows"}\\System32\\cmd.exe`;
}

const event = process.argv[2];
if (!(event in EVENTS) || process.argv.length !== 3) {
  process.stderr.write(`usage: larkcode-hook.mjs <${Object.keys(EVENTS).join("|")}>\n`);
  process.exit(1);
}
const inputText = readFileSync(0, "utf8");

const larkcode = findLarkCode(process.env);
let problem;
if (larkcode === undefined) {
  problem = "isn't on the PATH";
} else {
  // Windows runs .cmd shims only through the shell; the path is quoted and the arguments are fixed words. The shell
  // is named by its full path, because `shell: true` looks cmd.exe up on PATH when ComSpec isn't set, and the PATH a
  // hook gets may hold only larkcode's folder.
  const result =
    process.platform === "win32"
      ? spawnSync(`"${larkcode}" hook ${event}`, {
          input: inputText,
          encoding: "utf8",
          shell: windowsShell(process.env),
        })
      : spawnSync(larkcode, ["hook", event], { input: inputText, encoding: "utf8" });
  if (result.status === 0) {
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exit(0);
  }
  // larkcode's own error line first: when it exits before reading stdin, spawnSync also reports EPIPE, which says
  // nothing useful.
  const firstLine = (text) => (text ?? "").trim().split("\n")[0];
  const detail = firstLine(result.stderr) || firstLine(result.error?.message);
  problem = `failed${detail ? ` (${detail})` : ""}`;
}

let input;
try {
  input = JSON.parse(inputText);
} catch {
  input = undefined;
}
const root = projectOf(input);
if (root !== undefined) process.stdout.write(`${JSON.stringify(fallback(event, root, problem))}\n`);
process.exit(0);
