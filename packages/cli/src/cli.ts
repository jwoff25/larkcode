import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  checkModels,
  envWithSavedKeys,
  HarnessStore,
  LarkCodeError,
  type ModelCheckResult,
  type ModelCheckTarget,
  modelCheckTargets,
  TRUST_ALL_ENDPOINTS,
  withActivity,
} from "@larkcode/core";
import { t } from "@larkcode/i18n";
import type { TokenUsage } from "@larkcode/providers";
import { type ModelRef, ModelRefSchema } from "@larkcode/schema";
import { z } from "zod";
import { activityPrinter, openNotePrinter } from "./activity-printer.js";
import { printBanner } from "./banner.js";
import { chatModeCommand } from "./chat-mode-commands.js";
import { chatGptCommand } from "./chatgpt-commands.js";
import { backCommand, nextCommand, restartCommand } from "./chunk-commands.js";
import { cliEndpointTrust, prepareState } from "./command-utils.js";
import { configCommand } from "./config-commands.js";
import { doctorCommand } from "./doctor-commands.js";
import { githubCommand } from "./github-commands.js";
import { skillsCommand } from "./guidance-commands.js";
import { helpText } from "./help.js";
import { historyCommand, revertCommand } from "./history-commands.js";
import { hookCommand } from "./hook-commands.js";
import { initCommand, modelsCommand } from "./init-commands.js";
import type { Io } from "./io.js";
import { keysCommand } from "./keys-commands.js";
import { languageCommand, useSavedLanguage } from "./language-commands.js";
import { migrateCommand } from "./migrate-commands.js";
import { permissionsCommand } from "./permissions-commands.js";
import { quizCommand, reexplainCommand } from "./quiz-commands.js";
import { recoverCommand } from "./recover-commands.js";
import { changeCommand, fixCommand, rejectCommand, replanCommand } from "./replan-commands.js";
import { reviewCommand } from "./review-commands.js";
import { approveCommand, planCommand, specCommand, statusCommand } from "./session-commands.js";
import { trustCommand } from "./trust-commands.js";
import { usageCommand } from "./usage-commands.js";
import { verifyCommand } from "./verify-commands.js";

export type { Io } from "./io.js";

/**
 * Runs a command that does long work (model calls, checks, checkpoints), printing its sub-steps as they happen (see
 * `activityPrinter`) when a person is watching the terminal. Piped output keeps to the step's own lines, with what is left for
 * the user to look at on stderr, and commands whose output programs read, such as `hook`, don't use it at all.
 */
function showingActivity(io: Io, command: () => Promise<number>): Promise<number> {
  return withActivity(io.stdoutIsTTY ? activityPrinter(io) : openNotePrinter(io), command);
}

/** Runs one CLI invocation and returns the exit code. Kept free of process globals so tests can drive it. */
export async function run(argv: string[], io: Io, version = "0.0.0"): Promise<number> {
  try {
    await useSavedLanguage(io);
    const [command, ...rest] = argv;
    switch (command) {
      case undefined:
      case "-h":
      case "--help":
      case "help":
        printBanner(io);
        io.out(helpText());
        return command === undefined ? 1 : 0;
      case "-v":
      case "--version":
        io.out(version);
        return 0;
      case "init":
        return await initCommand(rest, await withKeys(io));
      case "models":
        return await modelsCommand(rest, await withKeys(io));
      case "keys":
        return await keysCommand(rest, io);
      case "language":
        return await languageCommand(rest, io);
      case "config":
        return await configCommand(rest, io);
      case "doctor":
        return await doctorCommand(rest, io);
      case "hld":
      case "spec":
        return await showingActivity(io, async () => specCommand(rest, await withKeys(io)));
      case "approve":
        return await showingActivity(io, async () => approveCommand(rest, await withKeys(io)));
      case "lld":
      case "plan":
        return await showingActivity(io, async () => planCommand(rest, await withKeys(io)));
      case "next":
        return await showingActivity(io, async () => nextCommand(rest, await withKeys(io)));
      case "back":
        return await showingActivity(io, async () => backCommand(rest, await withKeys(io)));
      case "restart":
        return await restartCommand(rest, io);
      case "history":
        return await historyCommand(rest, io);
      case "usage":
        return await usageCommand(rest, io);
      case "skills":
        return await skillsCommand(rest, io);
      case "revert":
        return await revertCommand(rest, io);
      case "review":
        return await showingActivity(io, async () => reviewCommand(rest, await withKeys(io)));
      case "change":
        return await showingActivity(io, async () => changeCommand(rest, await withKeys(io)));
      case "fix":
        return await showingActivity(io, async () => fixCommand(rest, await withKeys(io)));
      case "reject":
        return await showingActivity(io, async () => rejectCommand(rest, await withKeys(io)));
      case "quiz":
        return await showingActivity(io, async () => quizCommand(rest, await withKeys(io)));
      case "reexplain":
        return await showingActivity(io, async () => reexplainCommand(rest, await withKeys(io)));
      case "verify":
        return await showingActivity(io, async () => verifyCommand(rest, await withKeys(io)));
      case "replan":
        return await showingActivity(io, async () => replanCommand(rest, await withKeys(io)));
      case "status":
        return await statusCommand(rest, io);
      case "chat-mode":
        return await chatModeCommand(rest, io);
      case "check-models":
        return await checkModelsCommand(rest, await withKeys(io));
      case "hook":
        return await hookCommand(rest, io);
      case "trust":
        return await trustCommand(rest, await withKeys(io));
      case "migrate":
        return await migrateCommand(rest, io);
      case "recover":
        return await recoverCommand(rest, io);
      case "permissions":
        return await permissionsCommand(rest, io);
      case "chatgpt":
        return await chatGptCommand(rest, io);
      case "github":
        return await githubCommand(rest, io);
      default:
        io.err(t`Unknown command: ${command}\n\n${helpText()}`);
        return 1;
    }
  } catch (err) {
    if (io.signal?.aborted) {
      // Ctrl-C: whatever was interrupted threw on the way out (often an AbortError); that's not a bug.
      io.err(t`larkcode: cancelled`);
      return 130;
    }
    if (err instanceof LarkCodeError || isParseArgsError(err)) {
      io.err(t`larkcode: ${err.message}`);
      return 1;
    }
    throw err;
  }
}

async function checkModelsCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      provider: { type: "string" },
      model: { type: "string" },
      "base-url": { type: "string" },
      "api-key-env": { type: "string" },
    },
  });
  if (positionals.length > 1) throw new LarkCodeError(t`check-models takes at most one path`);
  const hasModelFlags = [values.provider, values.model, values["base-url"], values["api-key-env"]].some(
    (v) => v !== undefined,
  );
  if (hasModelFlags && positionals.length > 0) {
    throw new LarkCodeError(t`check-models takes either a path or --provider and --model, not both`);
  }
  const targets = hasModelFlags
    ? [{ ref: parseModelFlags(values), roles: [] }]
    : await configuredTargets(resolve(io.cwd, positionals[0] ?? "."), io);

  io.out(t`Checking ${targets.length} model${targets.length === 1 ? "" : "s"} with a sample planner prompt...`);
  // A --base-url the user typed is theirs to trust; one from a project's config.json is checked first.
  const trust = hasModelFlags ? TRUST_ALL_ENDPOINTS : cliEndpointTrust(io);
  const results = await checkModels(targets, { env: io.env, fetch: io.fetch, signal: io.signal, trust });
  for (const result of results) printCheckResult(result, io);
  const failed = results.filter((r) => !r.ok).length;
  if (failed === 0) return 0;
  io.err(t`${failed} of ${results.length} model${results.length === 1 ? "" : "s"} failed the check.`);
  return 1;
}

async function configuredTargets(root: string, io: Io): Promise<ModelCheckTarget[]> {
  await prepareState(root, io);
  const store = new HarnessStore(root);
  if (!(await store.exists())) {
    throw new LarkCodeError(
      t`LarkCode isn't set up in ${root}. Run "larkcode init" first, or pass --provider and --model.`,
    );
  }
  const targets = modelCheckTargets(await store.readConfig());
  if (targets.length === 0) {
    throw new LarkCodeError(
      t`No models are set in ${store.path("config.json")}. Add one under "models", or pass --provider and --model.`,
    );
  }
  return targets;
}

function parseModelFlags(values: {
  provider?: string;
  model?: string;
  "base-url"?: string;
  "api-key-env"?: string;
}): ModelRef {
  if (values.provider === undefined || values.model === undefined) {
    throw new LarkCodeError(t`--provider and --model are both required to check a single model`);
  }
  const parsed = ModelRefSchema.safeParse({
    provider: values.provider,
    model: values.model,
    baseUrl: values["base-url"],
    apiKeyEnv: values["api-key-env"],
  });
  if (!parsed.success) throw new LarkCodeError(t`Invalid model flags:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

function printCheckResult(result: ModelCheckResult, io: Io): void {
  const label = `${result.ref.provider}:${result.ref.model}${result.roles.length > 0 ? ` (${result.roles.join(", ")})` : ""}`;
  if (!result.ok) {
    io.out(t`FAIL ${label}: ${result.error}`);
    return;
  }
  io.out(
    t`pass ${label}: valid output on attempt ${result.attempts} (${result.stepCount} steps, ${formatUsage(result.usage)})`,
  );
  for (const warning of result.warnings) io.out(t`     warning: ${warning}`);
}

function formatUsage(usage: TokenUsage): string {
  return t`${usage.inputTokens ?? "?"} tokens in / ${usage.outputTokens ?? "?"} out`;
}

/**
 * `io` with the API keys saved by `larkcode keys` filling in the variables the environment leaves unset, for commands
 * that call models. (`status` and `hook` never do, so a broken keys file can't get in the way of them.)
 */
async function withKeys(io: Io): Promise<Io> {
  return { ...io, env: await envWithSavedKeys(io.env) };
}

/** `node:util` parseArgs throws plain errors tagged with ERR_PARSE_ARGS_* codes for bad flags. */
function isParseArgsError(err: unknown): err is Error {
  return err instanceof Error && "code" in err && typeof err.code === "string" && err.code.startsWith("ERR_PARSE_ARGS");
}
