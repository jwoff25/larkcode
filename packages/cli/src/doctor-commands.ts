import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import {
  checkHarness,
  defaultKeysFile,
  HarnessStore,
  isChatGptSignedIn,
  LarkCodeError,
  openProjectState,
  providersWithKeys,
  UserKeyStore,
  withSavedKeys,
} from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { DEFAULT_API_KEY_ENV } from "@larkcode/providers";
import { RoleSchema, SetupProviderSchema } from "@larkcode/schema";
import { printBanner } from "./banner.js";
import { singlePath } from "./command-utils.js";
import { otherSetupProviders } from "./init-commands.js";
import type { Io } from "./io.js";

/** One line of the report. `fail` means LarkCode can't work until it is fixed; `warn` is worth fixing. */
export interface DoctorCheck {
  status: "ok" | "warn" | "fail" | "info";
  message: string;
  fix?: string;
}

/** What the doctor looks at outside the project, so tests can stand in for the machine. */
export interface DoctorProbe {
  nodeVersion: string;
  /** Runs a program and returns its trimmed stdout, or undefined when it can't be run or fails. */
  run(program: string, args: readonly string[], cwd: string): Promise<string | undefined>;
  /** The full path of `program` on PATH, or undefined. */
  findOnPath(program: string): Promise<string | undefined>;
}

/** The oldest Node major version LarkCode runs on (see `engines` in package.json). */
const MIN_NODE_MAJOR = 22;

/** `larkcode doctor [path]`: checks everything LarkCode needs and says how to fix what's missing. */
export async function doctorCommand(args: string[], io: Io): Promise<number> {
  const root = singlePath("doctor", args, io);
  const checks = await doctorChecks(root, io.env, systemProbe(io.env));
  printBanner(io);
  for (const check of checks) {
    io.out(`${STATUS_LABELS[check.status]} ${check.message}`);
    if (check.fix) io.out(t`     fix: ${check.fix}`);
  }
  const failed = checks.filter((check) => check.status === "fail").length;
  io.out(failed === 0 ? t`LarkCode is ready.` : t`${failed} problem${failed === 1 ? "" : "s"} to fix first.`);
  return failed === 0 ? 0 : 1;
}

const STATUS_LABELS: Readonly<Record<DoctorCheck["status"], string>> = {
  ok: "ok  ",
  warn: "warn",
  fail: "FAIL",
  info: "    ",
};

/** Every check, in the order a new user would fix them. */
export async function doctorChecks(root: string, env: Io["env"], probe: DoctorProbe): Promise<DoctorCheck[]> {
  const saved = await savedKeys(env);
  const keyEnv = withSavedKeys(env, saved.keys);
  const isSignedIn = await isChatGptSignedIn(env);
  const [git, identity, onPath, project, pnpm, claude] = await Promise.all([
    gitCheck(root, probe),
    identityCheck(root, probe),
    pathCheck(probe),
    projectChecks(root, keyEnv, isSignedIn),
    pnpmCheck(probe),
    claudeCheck(root, probe),
  ]);
  return [
    nodeCheck(probe.nodeVersion),
    git,
    identity,
    onPath,
    saved.check ?? keysCheck(env, saved.keys, isSignedIn),
    ...project,
    ...(pnpm ? [pnpm] : []),
    claude,
  ];
}

function nodeCheck(version: string): DoctorCheck {
  const major = Number.parseInt(version, 10);
  if (major >= MIN_NODE_MAJOR) return { status: "ok", message: t`Node ${version}` };
  return {
    status: "fail",
    message: t`Node ${version} is too old; LarkCode needs ${MIN_NODE_MAJOR} or newer`,
    fix: t`install Node ${MIN_NODE_MAJOR} from https://nodejs.org (or "nvm install ${MIN_NODE_MAJOR}")`,
  };
}

async function gitCheck(root: string, probe: DoctorProbe): Promise<DoctorCheck> {
  const version = await probe.run("git", ["--version"], root);
  if (version) return { status: "ok", message: version };
  return {
    status: "fail",
    message: t`git isn't installed (LarkCode keeps its checkpoints in git)`,
    fix: t`on a Mac run "xcode-select --install"; elsewhere install git from https://git-scm.com`,
  };
}

async function identityCheck(root: string, probe: DoctorProbe): Promise<DoctorCheck> {
  const [name, email] = await Promise.all([
    probe.run("git", ["config", "user.name"], root),
    probe.run("git", ["config", "user.email"], root),
  ]);
  if (name && email) return { status: "ok", message: t`git identity: ${name} <${email}>` };
  return {
    status: "warn",
    message: t`git has no name or email set, so checkpoints don't say who made them`,
    fix: t`git config --global user.name "Your Name" && git config --global user.email you@example.com`,
  };
}

async function pathCheck(probe: DoctorProbe): Promise<DoctorCheck> {
  const found = await probe.findOnPath("larkcode");
  if (found) return { status: "ok", message: t`larkcode is on your PATH (${found})` };
  return {
    status: "warn",
    message: t`larkcode isn't on your PATH, so the Claude Code plugin can't run it`,
    fix: t`choose Install Command Line Tool… in the LarkCode app, or run "node scripts/install.mjs" in a LarkCode clone`,
  };
}

async function savedKeys(env: Io["env"]): Promise<{ keys: Record<string, string>; check?: DoctorCheck }> {
  const store = new UserKeyStore(defaultKeysFile(env));
  try {
    return { keys: await store.read() };
  } catch (err) {
    if (!(err instanceof LarkCodeError)) throw err;
    return {
      keys: {},
      check: { status: "fail", message: err.message, fix: t`delete ${store.path}, then "larkcode keys set"` },
    };
  }
}

function keysCheck(env: Io["env"], saved: Readonly<Record<string, string>>, isSignedIn: boolean): DoctorCheck {
  const ready = providersWithKeys(withSavedKeys(env, saved));
  if (ready.length === 0 && !isSignedIn) {
    return {
      status: "warn",
      message: t`no API key found for any model provider (fine if you only use Ollama)`,
      fix: t`larkcode keys set anthropic   (or ${keyedSetupProviders().join(", ")})`,
    };
  }
  const described = ready.map((provider) => {
    const name = DEFAULT_API_KEY_ENV[provider] ?? "";
    return `${provider} (${(env[name] ?? "").trim() !== "" ? t`environment` : t`saved`})`;
  });
  if (isSignedIn) described.push(t`chatgpt (signed in)`);
  return { status: "ok", message: t`API keys: ${described.join(", ")}` };
}

/** The project's models and their keys, when `root` is a LarkCode project. */
async function projectChecks(root: string, env: Io["env"], isSignedIn: boolean): Promise<DoctorCheck[]> {
  await openProjectState(root);
  const store = new HarnessStore(root);
  if (!(await store.exists())) {
    return [{ status: "info", message: t`no LarkCode project in ${root} (run "larkcode init" in a project folder)` }];
  }
  const problems = await checkHarness(root);
  if (problems.length > 0) {
    return problems.map((problem) => ({
      status: "fail",
      message: t`LarkCode's ${problem.file} ${problem.message}`,
      fix: t`larkcode recover   (shows the ways to repair, restore or start fresh)`,
    }));
  }
  const config = await store.readConfig();
  const unset = RoleSchema.options.filter((role) => !config.models[role]);
  const checks: DoctorCheck[] = [];
  if (unset.length > 0) {
    checks.push({
      status: "fail",
      message: t`no model is set for: ${unset.join(", ")}`,
      fix: t`larkcode models anthropic   (or ${otherSetupProviders()}; or the desktop app's Settings)`,
    });
  }
  if (!isSignedIn && Object.values(config.models).some((ref) => ref?.provider === "chatgpt")) {
    checks.push({
      status: "fail",
      message: t`the project's models use your ChatGPT plan, and you aren't signed in`,
      fix: t`larkcode chatgpt signin`,
    });
  }
  const missingKeys = new Set<string>();
  for (const ref of Object.values(config.models)) {
    const name = ref && (ref.apiKeyEnv ?? DEFAULT_API_KEY_ENV[ref.provider]);
    if (name && (env[name] ?? "").trim() === "") missingKeys.add(name);
  }
  for (const name of missingKeys) {
    checks.push({
      status: "fail",
      message: t`the project's models need ${name}, which isn't set`,
      fix: t`larkcode keys set ${name}`,
    });
  }
  if (checks.length === 0) {
    const models = [...new Set(Object.values(config.models).map((ref) => ref && `${ref.provider}:${ref.model}`))];
    checks.push({
      status: "ok",
      message: t`project models: ${models.join(", ")} (run "larkcode check-models" to try them)`,
    });
  }
  return checks;
}

/**
 * pnpm only matters when building LarkCode from a clone, so a missing pnpm is a note, and a present one says nothing.
 * Turborepo finds pnpm on PATH, so "corepack pnpm build" alone fails with "Unable to find package manager binary".
 */
async function pnpmCheck(probe: DoctorProbe): Promise<DoctorCheck | undefined> {
  if (await probe.findOnPath("pnpm")) return undefined;
  return {
    status: "info",
    message: t`pnpm isn't on your PATH (only needed to build LarkCode from a clone)`,
    fix: t`corepack enable pnpm   (with sudo if it says permission denied)`,
  };
}

async function claudeCheck(root: string, probe: DoctorProbe): Promise<DoctorCheck> {
  const found = await probe.findOnPath("claude");
  if (!found) return { status: "info", message: t`Claude Code not found (only needed for the LarkCode plugin)` };
  const plugins = await probe.run("claude", ["plugin", "list", "--json"], root);
  if (plugins?.includes('"larkcode@'))
    return { status: "ok", message: t`the LarkCode plugin is installed in Claude Code` };
  return {
    status: "warn",
    message: t`Claude Code is installed (${found}), but the LarkCode plugin isn't`,
    fix: t`in Claude Code, run "/plugin marketplace add jwoff25/larkcode" then "/plugin install larkcode@larkcode" (or run "node scripts/install.mjs --plugin" in a LarkCode clone)`,
  };
}

/** The real machine: runs programs with execFile and searches PATH (with PATHEXT on Windows). */
export function systemProbe(env: Io["env"], platform: NodeJS.Platform = process.platform): DoctorProbe {
  const execFileAsync = promisify(execFile);
  return {
    nodeVersion: process.versions.node,
    run: async (program, args, cwd) => {
      try {
        const { stdout } = await execFileAsync(program, [...args], { cwd, timeout: 10_000, windowsHide: true });
        return stdout.trim() || undefined;
      } catch {
        // Not installed, or the setting is absent (git config exits 1): either way there is nothing to report.
        return undefined;
      }
    },
    findOnPath: (program) => findOnPath(program, env, platform),
  };
}

/** The first `program` on `env.PATH` that can be run, trying each PATHEXT extension on Windows. */
export async function findOnPath(
  program: string,
  env: Io["env"],
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : delimiter).filter((dir) => dir !== "");
  const extensions = platform === "win32" ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = join(dir, `${program}${extension}`);
      try {
        await access(candidate, platform === "win32" ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch {
        // Not here; keep looking.
      }
    }
  }
  return undefined;
}

/** The setup providers besides Anthropic that need a key, for the "save a key" hint. */
function keyedSetupProviders(): string[] {
  return SetupProviderSchema.options.filter((p) => p !== "anthropic" && DEFAULT_API_KEY_ENV[p] !== undefined);
}
