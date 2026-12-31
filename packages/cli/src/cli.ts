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
import type { TokenUsage } from "@larkcode/providers";
import { type ModelRef, ModelRefSchema, ProviderKindSchema } from "@larkcode/schema";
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
import { historyCommand, revertCommand } from "./history-commands.js";
import { hookCommand } from "./hook-commands.js";
import { initCommand, modelsCommand } from "./init-commands.js";
import type { Io } from "./io.js";
import { keysCommand } from "./keys-commands.js";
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

const HELP = `LarkCode: build software with an AI that teaches.

Usage: larkcode <command> [options]

Getting started:
  init [path]    Set LarkCode up in a project (default: the current directory):
                 picks models (on a terminal it asks). LarkCode keeps
                 its files outside the project, in your LarkCode folder
                   --mode <learn|pro|custom>   Starting preset (default: learn)
                   --provider <name>           Use this provider's default model for every role
                                               (default: the first one with a key): anthropic,
                                               openai, chatgpt, google, deepseek,
                                               qwen, alibaba-token-plan, kimi, glm, minimax
                                               or ollama
                   --model <id>                Use this model instead of the provider's default
                   --region <global|china>     For qwen, kimi, glm and minimax: use the
                                               mainland-China endpoint (default: global)
                   --force                     Start over where LarkCode is already set up
                   --agent-notes               Also add LarkCode's instructions for AI coding
                                               agents (Cursor, Codex, ...) to AGENTS.md
  keys           List the API keys LarkCode can use, and where each comes from
    set <provider|VAR>         Save a key for every project (asked for, hidden;
                               or piped on stdin), such as "keys set anthropic",
                               or "keys set github" for a GitHub token
    remove <provider|VAR>      Forget a saved key
  chatgpt        Show the ChatGPT account LarkCode is signed in to. Its Plus or Pro
                 plan (the one Codex uses) then runs the "chatgpt" provider's models
    signin                     Sign in, in your browser
                   --new-account               Not the account used last time
    signout                    Sign out here and in ChatGPT
    models                     List the models your plan can run
  models [provider] [path]
                 Show each role's model, or put every role on a provider's model
                   --model <id>                Instead of the provider's default
                   --region <global|china>     The provider's mainland-China endpoint
                   --list                      List the provider's models; changes nothing
                   --search <text>             With --list: only the models that match
  config [path]  Show every project setting: mode, explanations, quizzes, manual
                 tests, chunk size, each role's model and the check commands (the
                 same settings as the desktop app's Settings)
    set <key> <value>... [path]
                               Change settings, saved together, such as
                               "config set depth brief" or "config set
                               models.all openai-compatible:qwen3
                               models.all.baseUrl http://localhost:1234/v1".
                               Setting mode also applies its preset
    unset <key> [path]         Remove an optional setting, such as a role's
                               model, models.planner.baseUrl or checks.test
  doctor [path]  Check that everything LarkCode needs is set up, and say how to
                 fix what isn't

Working on a project:
  hld <request>  Have the planner write the High Level Design (spec.md)
                 for what you want to build, asking clarifying questions first.
                 "spec" does the same
                   --feedback <text>           Revise the current HLD instead
  change <what>  Have a small change (up to about 200 lines) written in one chunk,
                 with no HLD or LLD, once the task before it is finished
  approve [path] Approve whatever is waiting for you: the HLD, the LLD, the
                 current chunk or a re-plan. If you edited the chunk, LarkCode
                 reviews your edits first; if you changed direction, it updates
                 the rest of the plan. Then shows the next chunk
  fix [path]     Have a problem in the current chunk fixed, keeping its approach
                   --problem <text>            What is wrong with it (asked if not given)
                   --discard-edits             Even if you have changed the chunk's files
  reject [path]  Reject the current chunk and get a different approach, or turn
                 down a proposed re-plan (the old plan stays)
                   --reason <why>              Why, such as "too complex" (asked if not given)
                   --discard-edits             Even if you have changed the chunk's files
  review         Show the review of your edits to the current chunk
    accept <n>                 Apply LarkCode's proposed fix or completion
    reject <n>                 Keep your code as it is
    answer <n> <kind>          Say what an edit is: partial, bug, style,
                               early-work or direction-change
  lld [path]     Write the Low Level Design (lld.md) and the chunks; each
                 chunk is written and built when you reach it. Shows the LLD's
                 chunks once written. "plan" does the same
                   --feedback <text>           Rewrite the LLD to address this
  replan [path]  Update the rest of the plan after a change of direction, or show
                 the proposed plan diff
                   --feedback <text>           Revise the proposed re-plan
  quiz           Take the multiple-choice quiz on the current chunk (on a
                 terminal it asks each question, then grades your answers);
                 after a failed round, run it again for new questions
    answer <answer>...         Answer every question at once, in order, each
                               with a choice's letter (A, B...)
    skip                       Skip the quiz, where quizzes are optional
  verify         Get manual tests for the current chunk, to try by hand (on a
                 terminal it asks about each one); check them off, then approve
    check <n>...               Check off the tests that worked
    uncheck <n>...             Put tests back on the list
    skip                       Skip them, where manual tests are optional
  reexplain [path]
                 Explain the current chunk again, another way
                   --focus <what>              What you found unclear
  next [path]    Write the current chunk into your files and show it with its
                 explanation (shows it again if it is already waiting)
  back [path]    Take the current chunk out of your files and reopen the previous one
                   --discard-edits             Even if you have changed its files
                   --to <chunk>                Go back to an earlier chunk (such as 007)
                                               and continue from there; saves a checkpoint
  restart plan|spec|fresh [path]
                 Start the task over from any phase: the LLD's review (every
                 chunk undone), the HLD's review (LLD dropped too), or a blank
                 request; everything is saved in a checkpoint first
  recover [repair|restore|reset] [path]
                 When LarkCode's files for a project are broken: show what is
                 wrong, then fix what can be fixed in place (repair), restore
                 them from the newest sound checkpoint (restore), or remove them
                 to set the project up again (reset). The old files are saved
                 first; your code is never changed
  migrate [path...]
                 Move projects from older versions to the new layout: LarkCode's
                 files go from .harness/ in the project to your LarkCode folder.
                 Any other command, or opening the project in the app, does this
                 for that project too
  skills [path]  List the AGENTS.md / CLAUDE.md instructions and the skills the
                 models are given, the skills the current task uses, and any
                 left out and why
  history [path] List the approved chunks' commits on your branch (each approved
                 chunk is its own commit), with the files each changed
  usage [path]   Show the tokens the project's model calls have used, for each
                 role: input (and how much the prompt cache served) and
                 output, and how full its context window was last time
  revert <commit> [file...]
                 Undo a chunk's commit, or only some of its files, with a new
                 commit; later changes to those files are kept
                   --path <dir>                The project (default: the current directory)
  status [path]  Show where the session is, what to do next, and where LarkCode
                 keeps its files for the project
                   --json                      As JSON, for scripts and agent tools
  chat-mode [code|plan|explain] [path]
                 Show the chat's mode, or switch it. Explain mode is read-only:
                 LarkCode only explains, refuses every command that would change
                 the project or the session, and the Claude Code plugin denies
                 edits and shell commands, until you switch back
  hook <event>   Claude Code plugin hooks; reads the hook's JSON on stdin
    pre-tool-use               Deny Edit/Write calls the session doesn't allow:
                               files outside the current chunk, more lines than
                               its budget, or code before a chunk is open; in
                               explain mode, every edit and shell command
    session-start              Tell Claude about the LarkCode session
  check-models [path]
                 Send a sample planner prompt to each model the project uses
                 and check that the replies pass schema validation
                   --provider <${ProviderKindSchema.options.join("|")}>
                   --model <id>                Check this model instead of the configured ones
                   --base-url <url>            API endpoint (required for openai-compatible; ollama defaults to localhost)
                   --api-key-env <VAR>         Read the API key from this variable
  trust [path]   Allow the custom endpoints (baseUrl) in the project's config.json to
                 receive your API keys; LarkCode asks before using a new one
  permissions    Show what the chat may read and run without asking, for this
                 project and every project (rules work like Claude Code's)
    allow|ask|deny <rule>...   Add rules such as "Read(~/notes/**)", "Bash(git log:*)"
                               or "Bash(npm test)"; deny wins, then ask, then allow
    add-dir <folder>...        Let the chat read and look around in another folder
    add-repo <owner/repo>...   Attach a GitHub repository the chat reads for context
    remove <rule|folder|repo>...
                               Take a rule, a folder or a repository out again
                   --global                    For every project, not just this one
                   --project <path>            For that project (default: this folder)
  github         Show the GitHub connection (token from "keys set github") and
                 whether the chat may write to GitHub
    access <off|ask|allow>     Let the chat write files to branches, open pull
                               requests and issues, and comment: never, after
                               you approve each write, or without asking
                   --project <path>            For that project only (default: every project)

Options:
  -h, --help     Show this help
  -v, --version  Show the version`;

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
    const [command, ...rest] = argv;
    switch (command) {
      case undefined:
      case "-h":
      case "--help":
      case "help":
        printBanner(io);
        io.out(HELP);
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
        io.err(`Unknown command: ${command}\n\n${HELP}`);
        return 1;
    }
  } catch (err) {
    if (io.signal?.aborted) {
      // Ctrl-C: whatever was interrupted threw on the way out (often an AbortError); that's not a bug.
      io.err("larkcode: cancelled");
      return 130;
    }
    if (err instanceof LarkCodeError || isParseArgsError(err)) {
      io.err(`larkcode: ${err.message}`);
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
  if (positionals.length > 1) throw new LarkCodeError("check-models takes at most one path");
  const hasModelFlags = [values.provider, values.model, values["base-url"], values["api-key-env"]].some(
    (v) => v !== undefined,
  );
  if (hasModelFlags && positionals.length > 0) {
    throw new LarkCodeError("check-models takes either a path or --provider and --model, not both");
  }
  const targets = hasModelFlags
    ? [{ ref: parseModelFlags(values), roles: [] }]
    : await configuredTargets(resolve(io.cwd, positionals[0] ?? "."), io);

  io.out(`Checking ${targets.length} model${targets.length === 1 ? "" : "s"} with a sample planner prompt...`);
  // A --base-url the user typed is theirs to trust; one from a project's config.json is checked first.
  const trust = hasModelFlags ? TRUST_ALL_ENDPOINTS : cliEndpointTrust(io);
  const results = await checkModels(targets, { env: io.env, fetch: io.fetch, signal: io.signal, trust });
  for (const result of results) printCheckResult(result, io);
  const failed = results.filter((r) => !r.ok).length;
  if (failed === 0) return 0;
  io.err(`${failed} of ${results.length} model${results.length === 1 ? "" : "s"} failed the check.`);
  return 1;
}

async function configuredTargets(root: string, io: Io): Promise<ModelCheckTarget[]> {
  await prepareState(root, io);
  const store = new HarnessStore(root);
  if (!(await store.exists())) {
    throw new LarkCodeError(
      `LarkCode isn't set up in ${root}. Run "larkcode init" first, or pass --provider and --model.`,
    );
  }
  const targets = modelCheckTargets(await store.readConfig());
  if (targets.length === 0) {
    throw new LarkCodeError(
      `No models are set in ${store.path("config.json")}. Add one under "models", or pass --provider and --model.`,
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
    throw new LarkCodeError("--provider and --model are both required to check a single model");
  }
  const parsed = ModelRefSchema.safeParse({
    provider: values.provider,
    model: values.model,
    baseUrl: values["base-url"],
    apiKeyEnv: values["api-key-env"],
  });
  if (!parsed.success) throw new LarkCodeError(`Invalid model flags:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

function printCheckResult(result: ModelCheckResult, io: Io): void {
  const label = `${result.ref.provider}:${result.ref.model}${result.roles.length > 0 ? ` (${result.roles.join(", ")})` : ""}`;
  if (!result.ok) {
    io.out(`FAIL ${label}: ${result.error}`);
    return;
  }
  io.out(
    `pass ${label}: valid output on attempt ${result.attempts} (${result.stepCount} steps, ${formatUsage(result.usage)})`,
  );
  for (const warning of result.warnings) io.out(`     warning: ${warning}`);
}

function formatUsage(usage: TokenUsage): string {
  return `${usage.inputTokens ?? "?"} tokens in / ${usage.outputTokens ?? "?"} out`;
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
