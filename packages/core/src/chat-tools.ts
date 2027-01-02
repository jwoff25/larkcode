import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { t } from "@larkcode/i18n";
import { type MessageImage, ProviderRequestError } from "@larkcode/providers";
import { formatBytes, MAX_IMAGE_ATTACHMENT_BYTES, sniffAttachment } from "@larkcode/schema";
import { z } from "zod";
import { formatDuration, narrate, reportActivity, uniqueActivityKey } from "./activity.js";
import { ANSI_PATTERN, runCommand, scrubEnv } from "./checks.js";
import { type CommandRun, isInside, searchReach, withoutFiles } from "./command-files.js";
import { hideEnvValues, isEnvFile } from "./env-files.js";
import { envFilesNear, hideValuesIn } from "./env-output.js";
import { errorMessage, hasErrorCode, LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { GitHubClient, githubToken } from "./github.js";
import { GITHUB_READ_GUIDE, GITHUB_WRITE_GUIDE, type GitHubAction, parseGitHubAction } from "./github-tools.js";
import {
  type AlwaysAllow,
  alwaysAllowChoices,
  decidePermission,
  expandPath,
  isReadOnlyCommand,
  type PermissionContext,
  type PermissionRule,
  type PermissionStore,
  READ_ONLY_COMMANDS,
  readableFolders,
  type ToolRequest,
} from "./permissions.js";
import { type RunningAppOptions, renderRunningProcesses, renderTerminals, runningProcesses } from "./running-app.js";
import { skillRoots } from "./skills.js";
import { realPathOfNearest } from "./state-dir.js";
import { HarnessStore } from "./store.js";

/** Most tool calls the chat may make while answering one message, over all its rounds. */
export const MAX_TOOL_CALLS_PER_MESSAGE = 16;

/** Most times the chat model is asked again with tool results before it must answer. */
export const MAX_TOOL_ROUNDS = 5;

/** Most characters of one tool's output the model is shown. */
export const MAX_TOOL_OUTPUT_CHARS = 8000;

/** How long a command may take, and how long it may print nothing before it counts as stuck, in milliseconds. */
export interface CommandLimits {
  total: number;
  silence: number;
}

/**
 * The limits for a command the chat runs: minutes for an install or a build. Something that never ends, such as a dev
 * server, goes quiet and is stopped sooner.
 */
export const CHAT_COMMAND_LIMITS: CommandLimits = { total: 15 * 60_000, silence: 3 * 60_000 };

/** The limits for a read-only command, which is quick unless it waits for something (`tail -f`). */
export const CHAT_LOOK_LIMITS: CommandLimits = { total: 30_000, silence: 30_000 };

/** How long a command runs before the chat shows how it is getting on. */
const SHOW_PROGRESS_AFTER_MS = 2_000;

/** Most characters of a running command's last line of output that the chat shows. */
const MAX_PROGRESS_CHARS = 100;

/** How much of a running command's latest output is kept to find its last line. */
const MAX_RECENT_OUTPUT_CHARS = 4_000;

/** Most folder entries one read lists. */
const MAX_LISTED_ENTRIES = 300;

/**
 * A tool call the chat model asks for: `read` a file or list a folder at `path`, `run` `command` (the program and
 * its arguments, with no shell) in the folder `path`, `app`: look at what runs from the project and what LarkCode's
 * terminals printed, or `github`: `command` (an action and its arguments, see
 * `GITHUB_READ_GUIDE`) on the repository `path` (`owner/repo`). Paths are absolute, start with `~`, or are relative
 * to the project.
 */
export const ChatToolCallSchema = z.strictObject({
  tool: z.enum(["read", "run", "app", "github"]),
  path: z.string().min(1),
  /** For `run`: the program and its arguments, such as ["ls", "-la"]. For `github`: the action and its arguments. Empty for `read` and `app`. */
  command: z.array(z.string()).max(64),
});
export type ChatToolCall = z.infer<typeof ChatToolCallSchema>;

/** The `tools` field of a chat model's answer: what it wants to look at before it answers. */
export const ChatToolCallsSchema = z.array(ChatToolCallSchema).max(8).default([]);

/**
 * The `say` field of an answer that asks for tools: a sentence or two for the user on what the model is checking and
 * why, shown in the chat as it works. Empty when it answers.
 */
export const ToolNarrationSchema = z.string().max(600).default("");

/** What came of one tool call, as the model is shown it. */
export interface ChatToolResult {
  call: ChatToolCall;
  status: "done" | "denied" | "failed";
  output: string;
  /** The picture a `read` of an image file returned, sent to the model with its next request. */
  image?: MessageImage;
}

/** The pictures the tools returned, to send with the request that shows their results. */
export function toolImages(results: readonly ChatToolResult[]): MessageImage[] {
  return results.flatMap((result) => (result.image ? [result.image] : []));
}

/** The user's answer when asked whether the chat may go ahead. */
export type PermissionAnswer =
  | { kind: "once" }
  /** `choice` is the one of the question's `always` to save. */
  | { kind: "always"; choice: number }
  | { kind: "deny"; note?: string };

/** A request the permissions say to ask about. */
export interface PermissionQuestion {
  request: ToolRequest;
  /** Why it needs asking, such as "Outside the project and the extra folders". */
  reason: string;
  /** The `ask` rule that says to ask, if one does. */
  rule?: PermissionRule;
  /** What "always allow" can save for this project, narrowest first; empty when it asks every time. */
  always: AlwaysAllow[];
}

/** What the chat needs to use tools. */
export interface ChatToolsOptions {
  permissions: PermissionStore;
  /** The user's home folder, for `~`. */
  home: string;
  /** The environment commands run with; anything that looks like a credential is removed first. */
  env: Readonly<Record<string, string | undefined>>;
  /** Names of more variables to keep from commands, such as each model's `apiKeyEnv`. */
  secretEnvNames?: readonly string[];
  /** Asks the user. Unset: requests that need asking are refused. */
  ask?: (question: PermissionQuestion) => Promise<PermissionAnswer>;
  /**
   * Saves the project as it is and returns where (a checkpoint ref, or undefined when it can't be saved), before a
   * command that may change it runs: one that isn't read-only, run in or naming the project. Called before each such
   * command; see `chatCheckpointer` for one that saves once per message. Unset: nothing is saved first.
   */
  checkpoint?: () => Promise<string | undefined>;
  /** Told about each tool call, in a line for the chat's steps. */
  onStep?: (text: string) => void;
  signal?: AbortSignal;
  /** True in explain mode, which changes nothing: GitHub writes are refused. */
  isLookOnly?: boolean;
  /** Limits for every command; tests shorten them. Unset: `CHAT_COMMAND_LIMITS`, or `CHAT_LOOK_LIMITS` to look. */
  commandLimits?: CommandLimits;
  /** Makes GitHub's API requests; tests pass a fake. Unset: the global `fetch`. */
  fetch?: typeof fetch;
  /** The client's terminals, whose output the chat may look at. Unset: it has none. */
  terminals?: RunningAppOptions["terminals"];
  /** Lists the computer's processes; tests pass a fake. Unset: the system's own listing. */
  listProcesses?: RunningAppOptions["listProcesses"];
}

/** How a model that asks for tools fills `say` (see `ToolNarrationSchema`), shared by the chat and exploring roles. */
export const SAY_GUIDE =
  "Whenever you ask for tools, also set say: one or two plain sentences, in the first person, that the user reads " +
  "in the chat while you work, on what you are checking and why, and on what the last results told you if they " +
  "changed your mind. For example: \"First I'll check whether concurrently is installed, then read server/index.js " +
  'to see which port the server listens on." or "express-session is in package.json but not in node_modules, so ' +
  "I'll look at how the server starts.\" No filler, no tool syntax. Leave say empty when tools is empty.";

/** How a chat model asks for tools, shared by `CHAT_TOOLS_GUIDE` and `CHAT_LOOK_ONLY_TOOLS_GUIDE`. */
const TOOLS_HOW =
  "Tools: set tools to what you want to look at or run, and LarkCode asks you again with the results (reply and " +
  'route are ignored until then). Each tool is {tool, path, command}. {"tool": "read", "path": P, "command": []} ' +
  'returns the text of file P, or the entries of folder P, or shows you P when it is an image. {"tool": "run", "path": P, "command": ["ls", "-la"]} ' +
  "runs a command in folder P: the program, then each argument as its own string. There is no shell, so no pipes, " +
  "redirects, globs, variables or &&: list a folder first and name each file, and ask for several tools in the order " +
  "they must run. Paths are absolute, start with ~, or are relative to the project. Reading in the project and the " +
  "extra folders the user allowed, and read-only commands there (ls, cat, head, tail, wc, grep, ...), go ahead; " +
  "anything else asks the user first unless they allowed it, and a command that deletes files nearly always asks. Look at env files (.env and " +
  "the like) with read, never with a command: it shows their settings with the values hidden. LarkCode's own folder for " +
  "this project, named below, is open to you too: reading it, looking at its files (file, sips -g, find, diff, ...) " +
  "and copying files from it into the project with cp go ahead without asking, even if an earlier message says they " +
  "were refused. Only changing or deleting something in it asks. " +
  "Files the user attaches to messages are kept there: when they " +
  "mention an image or a file they sent before, or ask what they have sent, look there rather than ask for it again. " +
  '{"tool": "app", "path": ".", "command": []} returns what runs from the project right now, with the files changed ' +
  "since each program started, and the latest output of LarkCode's Terminal panel. It goes ahead without asking. " +
  GITHUB_READ_GUIDE;

/** System prompt text telling the chat how to use tools, to look and to do what the user asks. */
export const CHAT_TOOLS_GUIDE =
  `${TOOLS_HOW}${GITHUB_WRITE_GUIDE} Use tools to look before you answer, and to do what the user asks of their machine: delete or move ` +
  "files, wipe the project to start over, install packages, run git, scripts or builds. The user approves each " +
  "command that changes anything in a card before it runs, so never refuse such a request, never say you can't " +
  "change files, and never tell the user to do it themselves outside the app: ask for the commands. Before a " +
  "command changes the project, LarkCode saves it in a checkpoint. A command may take minutes, but it can't ask " +
  "anything (pass options such as --yes) and everything it started is stopped when it ends, so never start a dev " +
  "server or a watcher: tell the user the command to run in the Terminal panel. To wipe the project, delete everything in it but " +
  ".git (unless the user asks to remove that too); LarkCode's own state isn't in the project, and to clear the " +
  "task use a session action. When the user asks to have a file they sent in the project itself, copy it there with " +
  "cp (mkdir a folder that is missing first; both go ahead without asking); code that needs one gets it through the quick or plan routes. New code or code changes the user wants built still go " +
  "through the quick or plan routes, so they are reviewed in chunks; tools are for housekeeping and for what the " +
  "user explicitly tells you to run. Once the tools have run, say plainly what they did, from their results, " +
  "including anything that failed or that the user didn't allow. Leave tools empty when you can answer. " +
  SAY_GUIDE;

/** System prompt text for a chat that only looks (explain mode): tools to read and inspect, never to change. */
export const CHAT_LOOK_ONLY_TOOLS_GUIDE =
  `${TOOLS_HOW}Only use tools to look, never to change files: in explain mode LarkCode changes nothing, so if the ` +
  "user asks for a change, say they can switch back to code mode and ask there. Leave tools empty when you can " +
  `answer. ${SAY_GUIDE}`;

/**
 * Asks a chat model for an answer, running the tools it asks for and asking again with their results, until it
 * answers without tools or runs out of rounds (`MAX_TOOL_ROUNDS`). `ask` gets the results so far and how many more
 * rounds are left after this one; at 0 the model must answer.
 */
export async function answerWithTools<T extends { tools: readonly ChatToolCall[]; say?: string }>(
  projectRoot: string,
  tools: ChatToolsOptions | undefined,
  ask: (results: readonly ChatToolResult[], roundsLeft: number) => Promise<T>,
): Promise<T> {
  const results: ChatToolResult[] = [];
  for (let round = 0; ; round++) {
    const roundsLeft = MAX_TOOL_ROUNDS - round;
    let answer: T;
    try {
      answer = await ask(results, roundsLeft);
    } catch (err) {
      const isRefusal = err instanceof LarkCodeError && err.cause instanceof ProviderRequestError;
      if (!isRefusal || tools?.signal?.aborted || toolImages(results).length === 0) throw err;
      // Most likely a model that can't read images, which it only finds out by asking for one: go on without them.
      for (const result of results) {
        if (!result.image) continue;
        delete result.image;
        result.output = "(an image, which couldn't be shown to you: go by its name, and say you can't see it)";
      }
      answer = await ask(results, roundsLeft);
    }
    if (answer.tools.length === 0 || roundsLeft === 0) return answer;
    if (answer.say?.trim()) narrate(answer.say.trim());
    for (const call of answer.tools) {
      results.push(
        results.length >= MAX_TOOL_CALLS_PER_MESSAGE
          ? { call, status: "denied", output: `Not run: at most ${MAX_TOOL_CALLS_PER_MESSAGE} tools per message.` }
          : tools
            ? await runChatTool(projectRoot, call, tools)
            : { call, status: "denied", output: "Tools aren't available here." },
      );
    }
  }
}

/** The tool results as prompt text, or undefined before any tool ran. */
export function renderToolResults(results: readonly ChatToolResult[], roundsLeft: number): string | undefined {
  if (results.length === 0) return undefined;
  const blocks = results.map((result, i) => {
    const { call } = result;
    const what =
      call.tool === "read"
        ? `read ${call.path}`
        : call.tool === "app"
          ? "app"
          : call.tool === "github"
            ? `github ${JSON.stringify(call.command.slice(0, 3))} on ${call.path}`
            : `run ${JSON.stringify(call.command)} in ${call.path}`;
    return `--- tool ${i + 1}: ${what} (${result.status}) ---\n${result.output}\n--- end of tool ${i + 1} ---`;
  });
  const next =
    roundsLeft === 0
      ? "That was the last round of tools: leave tools empty and answer now with what you have."
      : "Answer now, or ask for more tools if you still need them.";
  return `Results of the tools you asked for:\n${blocks.join("\n\n")}\n\n${next}`;
}

/**
 * Runs one tool call if the permissions allow it, asking the user when they say to.
 * @returns a result for the model: never throws for a refused, missing or failing tool.
 */
export async function runChatTool(
  projectRoot: string,
  call: ChatToolCall,
  options: ChatToolsOptions,
): Promise<ChatToolResult> {
  const context: PermissionContext = {
    projectRoot: resolve(projectRoot),
    home: options.home,
    // The skill index gives the user's skills by path, for the chat to read when one fits.
    readableFolders: [
      ...skillRoots(projectRoot, { home: options.home, env: options.env })
        .filter((root) => root.scope === "user")
        .map((root) => root.dir),
    ],
    ...(options.isLookOnly ? { isLookOnly: true } : {}),
  };
  const step = (text: string) => options.onStep?.(text);
  if ((call.tool === "run" || call.tool === "github") && call.command.length === 0) {
    return {
      call,
      status: "failed",
      output: "command is empty: give the program (or GitHub action) and its arguments.",
    };
  }
  let github: GitHubAction | undefined;
  if (call.tool === "github") {
    try {
      github = parseGitHubAction(call.path, call.command);
    } catch (err) {
      return { call, status: "failed", output: errorMessage(err) };
    }
  }
  if (github?.access === "write" && options.isLookOnly) {
    return {
      call,
      status: "denied",
      output: t`Not allowed: explain mode changes nothing, so it can't write to GitHub.`,
    };
  }
  const request: ToolRequest = github
    ? {
        tool: "github",
        repository: `${github.repo.owner}/${github.repo.repo}`,
        access: github.access,
        summary: github.summary,
      }
    : await localRequest(call, context);
  const label =
    call.tool === "app" ? t`look at your running app and the Terminal panel` : describeRequest(request, context);
  const permissions = await options.permissions.forProject(context.projectRoot);
  let decision = decidePermission(request, permissions, context);
  let leftOut: string[] = [];
  if (request.tool === "run" && decision.decision === "allow" && decision.rule === undefined) {
    const reach = await searchReach(request, readableFolders(permissions, context), options.signal);
    if (reach?.leavesFolders && permissions.commandApproval !== "all") {
      decision = { decision: "ask", reason: t`It may follow links out of the project and the extra folders` };
    } else leftOut = reach?.envFiles ?? [];
  }
  if (decision.decision === "deny") {
    step(t`Not allowed to ${label}`);
    return { call, status: "denied", output: t`Not allowed: ${decision.reason}.` };
  }
  if (decision.decision === "ask") {
    if (!options.ask) {
      step(t`Not allowed to ${label}`);
      return {
        call,
        status: "denied",
        output: t`Not allowed: this needs the user's permission, and they can't be asked here.`,
      };
    }
    const always = alwaysAllowChoices(request, permissions, context);
    const answer = await options.ask({
      request,
      reason: decision.reason,
      ...(decision.rule ? { rule: decision.rule } : {}),
      always,
    });
    if (answer.kind === "deny") {
      step(t`You didn't allow LarkCode to ${label}`);
      const note = answer.note ? t` They said: ${answer.note}` : "";
      return { call, status: "denied", output: t`The user didn't allow this.${note}` };
    }
    if (answer.kind === "always") {
      const scope = { kind: "project", projectRoot: context.projectRoot } as const;
      const chosen = always[answer.choice];
      if (!chosen) throw new LarkCodeError(`There is no "always allow" choice ${answer.choice}.`);
      if (chosen.commandApproval) await options.permissions.setCommandApproval(scope, chosen.commandApproval);
      else await options.permissions.add(scope, { rules: chosen.rules, directories: chosen.directories });
    }
  }
  const ref = options.checkpoint && changesProject(request, context) ? await options.checkpoint() : undefined;
  const saved = ref ? `The project was saved in the checkpoint ${ref} before this ran.\n` : "";
  step(`${capitalise(label)}`);
  try {
    if (github) return { call, status: "done", output: cut(await runGitHub(github, options)) };
    if (call.tool === "app") return { call, status: "done", output: await lookAtApp(context.projectRoot, options) };
    if (request.tool === "read") return { call, status: "done", ...(await readForChat(request.path)) };
    const { cwd, command } = request as RunRequest;
    const toRun = leftOut.length > 0 ? { cwd, command: withoutFiles(command, leftOut) } : { cwd, command };
    const note =
      leftOut.length > 0
        ? `\nEnv files (${leftOut.join(", ")}) were left out: read one to see its settings, with the values hidden.`
        : "";
    return { call, status: "done", output: `${saved}${await runForChat(context.projectRoot, toRun, options)}${note}` };
  } catch (err) {
    if (options.signal?.aborted) throw err;
    return { call, status: "failed", output: errorMessage(err) };
  }
}

type RunRequest = Extract<ToolRequest, { tool: "run" }>;

/** What runs from the project, and the end of what the client's terminals printed. */
async function lookAtApp(root: string, options: ChatToolsOptions): Promise<string> {
  const [running, printed] = await Promise.all([
    runningProcesses(root, options),
    renderTerminals(root, options.terminals?.() ?? []),
  ]);
  const unseen =
    running === undefined
      ? "LarkCode couldn't list this computer's processes, so it can't tell what is running."
      : "Nothing is running from the project on this computer, as far as LarkCode can see.";
  return `${renderRunningProcesses(running) ?? unseen}\n\n${printed}`;
}

/**
 * A `read` or `run` call as a request on real paths, so a symlink in the project can't reach outside it unasked. A
 * look at the running app counts as reading the project, so a rule that denies that denies it too.
 */
async function localRequest(call: ChatToolCall, context: PermissionContext): Promise<ToolRequest> {
  if (call.tool === "app") return { tool: "read", path: await realPath(context.projectRoot) };
  const target = await realPath(expandPath(call.path, context));
  return call.tool === "read" ? { tool: "read", path: target } : { tool: "run", cwd: target, command: call.command };
}

/** Runs a GitHub action with the token from the environment. Writing needs one. */
async function runGitHub(action: GitHubAction, options: ChatToolsOptions): Promise<string> {
  const token = githubToken(options.env);
  if (action.access === "write" && token === undefined) {
    throw new LarkCodeError(
      t`No GitHub token is connected, so LarkCode can't write to GitHub. Connect one in GitHub settings.`,
    );
  }
  const client = new GitHubClient({
    ...(token ? { token } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return action.run(client);
}

/** The label of the checkpoint saved before the chat first changes the project in a message. */
export const BEFORE_CHAT_COMMAND_CHECKPOINT_LABEL = "before-chat-command";

/**
 * A `ChatToolsOptions.checkpoint` for one message: the first call checkpoints the project and LarkCode's state (and
 * logs it), later calls return the same ref. Undefined in a folder that isn't a git repository, where there is nowhere
 * to save it.
 */
export function chatCheckpointer(
  projectRoot: string,
  options: { signal?: AbortSignal; now?: () => Date } = {},
): () => Promise<string | undefined> {
  let saved: Promise<string | undefined> | undefined;
  const save = async (): Promise<string | undefined> => {
    const git = new GitHelper(projectRoot, { signal: options.signal });
    if (!(await git.isRepo())) return undefined;
    const store = new HarnessStore(projectRoot);
    const checkpoint = await git.checkpoint(BEFORE_CHAT_COMMAND_CHECKPOINT_LABEL, "LarkCode: before a chat command");
    const { chunkId } = await store.readCursor();
    const now = options.now ?? (() => new Date());
    await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId });
    return checkpoint.ref;
  };
  return (): Promise<string | undefined> => {
    saved ??= save();
    return saved;
  };
}

/** True when `request` is a command that may change the project: not read-only, and run in it or naming it. */
function changesProject(request: ToolRequest, context: PermissionContext): boolean {
  if (request.tool !== "run" || isReadOnlyCommand(request.command)) return false;
  // The request is on real paths, and the project can be opened through a link.
  const roots = [context.projectRoot, realPathOfNearest(context.projectRoot)];
  const inProject = (path: string) => roots.some((root) => isInside(root, path) || isInside(path, root));
  return inProject(request.cwd) || request.command.slice(1).some((arg) => inProject(resolve(request.cwd, arg)));
}

/** A request in words, with paths under the home folder shortened to `~`: "run `ls -la` in `~/notes`". */
export function describeRequest(request: ToolRequest, context: PermissionContext): string {
  if (request.tool === "read") return t`read \`${displayPath(request.path, context)}\``;
  if (request.tool === "github") return t`${request.summary} in ${request.repository} on GitHub`;
  return t`run \`${request.command.join(" ")}\` in \`${displayPath(request.cwd, context)}\``;
}

/** `path` relative to the project when inside it, else with the home folder shortened to `~`. */
export function displayPath(path: string, context: PermissionContext): string {
  if (isInside(context.projectRoot, path)) return relative(context.projectRoot, path) || ".";
  if (isInside(context.home, path)) {
    const rest = relative(context.home, path);
    return rest === "" ? "~" : `~/${rest.split("\\").join("/")}`;
  }
  return path;
}

async function realPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return path;
    throw err;
  }
}

/** A file's text, or a folder's entries (folders end in `/`), cut to `MAX_TOOL_OUTPUT_CHARS`; or an image to look at. */
async function readForChat(path: string): Promise<Pick<ChatToolResult, "output" | "image">> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(path);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) throw new LarkCodeError(t`${path} doesn't exist.`, { cause: err });
    throw err;
  }
  if (info.isDirectory()) {
    const entries = await readdir(path, { withFileTypes: true });
    const names = entries
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .sort((a, b) => a.localeCompare(b));
    const shown = names.slice(0, MAX_LISTED_ENTRIES);
    const more = names.length - shown.length;
    if (names.length === 0) return { output: "(empty folder)" };
    return { output: `${shown.join("\n")}${more > 0 ? `\n... and ${more} more` : ""}` };
  }
  const buffer = await readFile(path);
  const sniffed = sniffAttachment(buffer);
  if (sniffed.kind === "image" && buffer.length <= MAX_IMAGE_ATTACHMENT_BYTES) {
    return {
      output: `(an image, ${formatBytes(buffer.length)}, attached to this message)`,
      image: { mediaType: sniffed.mediaType, data: buffer.toString("base64") },
    };
  }
  if (buffer.subarray(0, 8000).includes(0)) return { output: `(binary file, ${buffer.length} bytes)` };
  // An env file anywhere reads with its values hidden, as in the rest of LarkCode.
  const text = buffer.toString("utf8");
  return { output: cut(isEnvFile(path.split(sep).join("/")) ? hideEnvValues(text) : text) };
}

async function runForChat(root: string, request: CommandRun, options: ChatToolsOptions): Promise<string> {
  // Spawning in a missing folder reports the program as missing, which would mislead the model.
  const folder = await stat(request.cwd).catch((err: unknown) => {
    if (hasErrorCode(err, "ENOENT")) return undefined;
    throw err;
  });
  if (!folder?.isDirectory())
    throw new LarkCodeError(t`${request.cwd} isn't a folder, so the command can't run there.`);
  const envFiles = await envFilesNear(root, request);
  const isLook = READ_ONLY_COMMANDS.includes(request.command[0] ?? "");
  const limits = options.commandLimits ?? (isLook ? CHAT_LOOK_LIMITS : CHAT_COMMAND_LIMITS);
  const progress = showProgress(request.command, (text) => hideValuesIn(text, envFiles));
  try {
    const result = await runCommand([...request.command], {
      cwd: request.cwd,
      env: scrubEnv(options.env, options.secretEnvNames),
      timeoutMs: limits.total,
      silenceTimeoutMs: limits.silence,
      onOutput: progress.onOutput,
      signal: options.signal,
    });
    const ending = result.timedOut
      ? stoppedNote(progress.elapsed(), limits)
      : `Exit code ${result.exitCode ?? "none"}.`;
    return `${cut(hideValuesIn(result.output, envFiles)) || "(no output)"}\n${ending}`;
  } finally {
    progress.stop();
  }
}

/** Why a command that didn't exit by itself ended, for the model. */
function stoppedNote({ total, silence }: CommandLimits, limits: CommandLimits): string {
  if (total >= limits.total) return `Stopped: it was still running after ${formatDuration(limits.total)}.`;
  if (silence >= limits.silence) {
    return (
      `Stopped: it printed nothing for ${formatDuration(limits.silence)}, so it was stuck, waiting for input, or ` +
      "something that keeps running, such as a server."
    );
  }
  return "It was killed before it finished.";
}

/**
 * Shows in the chat, once a second, how long a slow command has run and the last line it printed, as `hide` lets it be
 * seen. `stop` ends that; `elapsed` is how long it has run and been silent.
 */
function showProgress(
  command: readonly string[],
  hide: (text: string) => string,
): { onOutput: (text: string) => void; elapsed: () => CommandLimits; stop: () => void } {
  const key = uniqueActivityKey("chat-command");
  const startedAt = performance.now();
  let printedAt = startedAt;
  let recent = "";
  let isShown = false;
  const elapsed = () => ({ total: performance.now() - startedAt, silence: performance.now() - printedAt });
  const name = cutLine(command.join(" "));
  const timer = setInterval(() => {
    const { total } = elapsed();
    if (total < SHOW_PROGRESS_AFTER_MS) return;
    isShown = true;
    // A progress bar goes back to the start of its line rather than on to the next.
    const lines = hide(recent.replace(ANSI_PATTERN, "")).split(/[\r\n]+/);
    const last = lines.findLast((line) => line.trim() !== "")?.trim();
    reportActivity({
      key,
      message: t`Running \`${name}\` for ${formatDuration(total)}${last ? `: ${cutLine(last)}` : "..."}`,
    });
  }, 1_000);
  return {
    onOutput: (text) => {
      printedAt = performance.now();
      recent = (recent + text).slice(-MAX_RECENT_OUTPUT_CHARS);
    },
    elapsed,
    stop: () => {
      clearInterval(timer);
      if (!isShown) return;
      reportActivity({ key, message: t`\`${name}\` ran for ${formatDuration(elapsed().total)}`, done: true });
    },
  };
}

function cutLine(text: string): string {
  const line = text.replace(/\s+/g, " ");
  return line.length <= MAX_PROGRESS_CHARS ? line : `${line.slice(0, MAX_PROGRESS_CHARS)}…`;
}

function cut(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n... (cut: ${text.length - MAX_TOOL_OUTPUT_CHARS} more characters)`;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
