import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { msg, t, textOf } from "@larkcode/i18n";
import {
  type CommandApproval,
  CommandApprovalSchema,
  type GitHubWriteAccess,
  GitHubWriteAccessSchema,
} from "@larkcode/schema";
import { z } from "zod";
import { fileArguments, isEnvPath, isInside, namesEnvFile, printsEnvFile, realTarget } from "./command-files.js";
import { filesOnlyRead } from "./command-reads.js";
import { isDestructiveCommand, needsExactRule, runsAsAdministrator } from "./command-risk.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { projectStateDir, projectsDir, realPathOfNearest } from "./state-dir.js";
import { atomicWrite } from "./store.js";
import { userConfigDir } from "./user-config.js";

/** How to write a rule, for error messages. */
export const PERMISSION_RULE_HELP = msg(
  "Write a rule as Read, Read(<path>), Bash, Bash(<command>), Bash(<prefix>:*) or Bash(<prefix> *), GitHub, GitHub(<owner>/<repo>), GitHubWrite or GitHubWrite(<owner>/<repo>)",
);

/**
 * One permission rule, written as in Claude Code: `Read` (any file or folder), `Read(~/notes/**)` (a path or glob:
 * `*` within a folder name, `**` across folders; a path without either also covers everything inside it), `Bash`
 * (any command), `Bash(git status)` (exactly that command) or `Bash(npm run:*)`, also written `Bash(npm run *)` (that
 * command with any arguments).
 * GitHub repositories: `GitHub` (reading any repository), `GitHub(owner/repo)` or `GitHub(owner/*)`, and
 * `GitHubWrite...` the same way for writing to them (files on a branch, pull requests, issues, comments).
 */
export const PermissionRuleSchema = z.string().regex(/^(Read|Bash|GitHub|GitHubWrite)(\(.+\))?$/, {
  error: () => textOf(PERMISSION_RULE_HELP),
});
export type PermissionRule = z.infer<typeof PermissionRuleSchema>;

/**
 * What the chat may read and run without asking, modelled on Claude Code's permissions: `deny` rules win, then `ask`,
 * then `allow`. `additionalDirectories` are folders outside the project the chat may read and look around in as
 * freely as the project itself; `repositories` are GitHub repositories (`owner/repo`, or `owner/repo@branch`) it may
 * read the same way. Both are what the user attached to the chat for context. `githubWrite` is the default for
 * writing to GitHub, and `commandApproval` for running commands (a project's own setting wins over every project's).
 */
export const PermissionsSchema = z.strictObject({
  allow: z.array(PermissionRuleSchema).default([]),
  ask: z.array(PermissionRuleSchema).default([]),
  deny: z.array(PermissionRuleSchema).default([]),
  additionalDirectories: z.array(z.string().min(1)).default([]),
  repositories: z.array(z.string().min(3)).default([]),
  githubWrite: GitHubWriteAccessSchema.optional(),
  commandApproval: CommandApprovalSchema.optional(),
});
export type Permissions = z.infer<typeof PermissionsSchema>;

/** The three lists a rule can go in. */
export type PermissionList = "allow" | "ask" | "deny";

/** No rules and no extra folders. */
export function emptyPermissions(): Permissions {
  return { allow: [], ask: [], deny: [], additionalDirectories: [], repositories: [] };
}

/**
 * The permissions file: rules for every project (`global`) and rules for one project, keyed by its absolute path.
 * It lives in the user's own LarkCode folder, never in a project, so a cloned project can't grant itself anything.
 */
export const PermissionsFileSchema = z.strictObject({
  version: z.literal(1),
  global: PermissionsSchema.default(emptyPermissions),
  projects: z.record(z.string(), PermissionsSchema).default({}),
});
export type PermissionsFile = z.infer<typeof PermissionsFileSchema>;

/** Something the chat wants to do, with absolute paths. */
export type ToolRequest =
  | { tool: "read"; path: string }
  | {
      tool: "run";
      /** The folder the command runs in. */
      cwd: string;
      /** The program and its arguments; no shell is involved. */
      command: readonly string[];
    }
  | {
      tool: "github";
      /** `owner/repo`. */
      repository: string;
      access: "read" | "write";
      /** What it does, in words for the permission card: "read `src/index.ts`", "open a pull request from `fix`". */
      summary: string;
    };

/** Whether a request may go ahead, and the rule that decided it, if one did. */
export interface PermissionDecision {
  decision: "allow" | "ask" | "deny";
  rule?: PermissionRule;
  /** Why, in words, for the model and the user. */
  reason: string;
}

/** Where a request is judged from: the project and the user's home folder (for `~` in rules). */
export interface PermissionContext {
  projectRoot: string;
  home: string;
  /** More folders the chat may read without asking, like the project: the user's skill folders. */
  readableFolders?: readonly string[];
  /** True when the chat only looks (explain mode), so copying a file into the project asks. */
  isLookOnly?: boolean;
}

/**
 * Commands that only read, run without asking when they stay inside the project and the extra folders. Each is
 * checked for options that write (such as `sort -o`) by leaving those programs out altogether.
 */
export const READ_ONLY_COMMANDS: readonly string[] = ["ls", "cat", "head", "tail", "wc", "pwd", "stat", "grep", "du"];

/** Programs that only look at files, besides `READ_ONLY_COMMANDS`, that the chat may use on LarkCode's folder unasked. */
const VIEWING_COMMANDS: readonly string[] = ["cmp", "diff", "file", "md5", "md5sum", "sha256sum", "shasum", "strings"];

/** Programs that change, move or replace the files they are given. */
const FILE_CHANGING_COMMANDS: readonly string[] = [
  "chmod",
  "chown",
  "dd",
  "install",
  "ln",
  "mkdir",
  "mv",
  "patch",
  "rsync",
  "tee",
  "touch",
  "truncate",
  "copy",
  "move",
  "ren",
  "robocopy",
  "xcopy",
  "Copy-Item",
  "Move-Item",
  "Rename-Item",
  "Set-Content",
];

/** `find` options that delete, write or run something. */
const FIND_ACTIONS: readonly string[] = [
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf",
];

/** The project's state folder, as it is named and as it really is: it can be behind a link (a dotfiles setup, say). */
export function stateFolders(projectRoot: string): string[] {
  const dir = projectStateDir(projectRoot);
  return [...new Set([dir, realPathOfNearest(dir)])];
}

/** True when `path` is inside one of `folders`. */
function isInsideAny(folders: readonly string[], path: string): boolean {
  return folders.some((folder) => isInside(folder, path));
}

/**
 * Why `request` would break LarkCode itself, or undefined when it wouldn't. A command may not reach the state of
 * other projects, nor delete or replace this project's state folder as a whole: starting over is a session action. The
 * files inside this project's own folder are the user's call (see `decidePermission`). Rules can't allow these.
 */
export function harnessGuard(request: ToolRequest, context: PermissionContext): string | undefined {
  if (request.tool !== "run" || READ_ONLY_COMMANDS.includes(request.command[0] ?? "")) return undefined;
  const reason = t`that folder holds LarkCode's own state for its projects, so the chat can't change it: use a session action to start over`;
  const all = [projectsDir(), realPathOfNearest(projectsDir())];
  const own = stateFolders(context.projectRoot);
  const isOthers = (path: string) => isInsideAny(all, path) && !isInsideAny(own, path);
  const args = pathArguments(request);
  if (isOthers(request.cwd) || args.some(isOthers)) return reason;
  if (!isDestructiveCommand(request.command) && !isFileChanging(request)) return undefined;
  // Deleting or moving the folder itself, or one that holds it, takes the whole session with it.
  const isCopy = request.command[0] === "cp";
  if (!isCopy && args.some((path) => own.some((dir) => isInside(path, dir)))) return reason;
  // A script can name it without it being an argument of its own.
  const scripts = request.command.slice(1).filter((arg) => /\s/.test(arg));
  const namesFolder = (arg: string) => {
    // A path to something in this project's folder is fine; the folder itself, or another project's, isn't.
    const rest = own.reduce(
      (text, dir) =>
        text
          .split(`${dir}${sep}`)
          .reduce((before, after) => (/^\w/.test(after) ? before + after : `${before}${dir}${sep}${after}`)),
      arg,
    );
    return all.some((dir) => rest.includes(dir));
  };
  return scripts.some(namesFolder) ? reason : undefined;
}

/** True for a program that changes the files it is given, and for `cp`, which can replace one. */
function isFileChanging(request: Extract<ToolRequest, { tool: "run" }>): boolean {
  const program = request.command[0] ?? "";
  return program === "cp" || FILE_CHANGING_COMMANDS.includes(program);
}

/** True when a command deletes or changes something in this project's state folder, which asks every time. */
function changesOwnState(request: Extract<ToolRequest, { tool: "run" }>, context: PermissionContext): boolean {
  const own = stateFolders(context.projectRoot);
  if (request.command[0] === "cp") {
    const target = copyTarget(request);
    return target === undefined ? touchesOwnState(request, own) : isInsideAny(own, target);
  }
  return (isDestructiveCommand(request.command) || isFileChanging(request)) && touchesOwnState(request, own);
}

/** True when a command runs in this project's state folder or names something in it. */
function touchesOwnState(request: Extract<ToolRequest, { tool: "run" }>, own: readonly string[]): boolean {
  return (
    isInsideAny(own, request.cwd) ||
    pathArguments(request).some((path) => isInsideAny(own, path)) ||
    request.command.some((arg) => own.some((dir) => arg.includes(dir)))
  );
}

/** Where a plain `cp` writes, absolute; undefined when its options could make it another argument (`-t`, `--target-directory`). */
function copyTarget(request: Extract<ToolRequest, { tool: "run" }>): string | undefined {
  const args = request.command.slice(1);
  if (args.some((arg) => arg.startsWith("-") && !/^-[RrapnvfP]+$/.test(arg))) return undefined;
  const paths = args.filter((arg) => !arg.startsWith("-"));
  const target = paths.at(-1);
  return paths.length < 2 || target === undefined ? undefined : resolve(request.cwd, target);
}

/**
 * True for a command on LarkCode's folder for this project that can't harm anything, so it needs no permission: one
 * that only looks, or a copy from that folder into the project (outside `.git`).
 */
function isSafeOnOwnState(
  request: Extract<ToolRequest, { tool: "run" }>,
  folders: readonly string[],
  context: PermissionContext,
): boolean {
  const own = stateFolders(context.projectRoot);
  const [program = "", ...options] = request.command;
  if (!touchesOwnState(request, own)) return false;
  const allowed = [...folders, ...own];
  if (![request.cwd, ...pathArguments(request)].every((path) => isInsideAny(allowed, path))) return false;
  if (!staysInside(request, allowed) || namesEnvFile(request)) return false;
  if (program === "cp") {
    const target = copyTarget(request);
    return target !== undefined && !context.isLookOnly && isProjectFile(target, context.projectRoot);
  }
  if (program === "find") return !options.some((option) => FIND_ACTIONS.includes(option));
  // macOS's image tool: only `-g` reads; its other options change the picture in place.
  if (program === "sips")
    return options.every((option) => !option.startsWith("-") || option === "-g" || option === "--getProperty");
  if (program === "file") return !options.some((option) => /^-[^-]*C|^--compile/.test(option));
  return VIEWING_COMMANDS.includes(program);
}

/** True for a `mkdir` in the project, which harms nothing and is what a copy into a new folder needs first. */
function makesProjectFolder(request: Extract<ToolRequest, { tool: "run" }>, context: PermissionContext): boolean {
  const [program, ...args] = request.command;
  if (program !== "mkdir" || context.isLookOnly) return false;
  if (args.some((arg) => arg.startsWith("-") && !/^-[pv]+$/.test(arg))) return false;
  return pathArguments(request).every((path) => isProjectFile(path, context.projectRoot));
}

/** True when `path` really is in the project (a link can lead out of it) and not in a `.git` folder. */
function isProjectFile(path: string, projectRoot: string): boolean {
  const root = realPathOfNearest(resolve(projectRoot));
  const real = realPathOfNearest(path);
  return isInside(root, real) && !relative(root, real).split(sep).includes(".git");
}

/** True when the files a command names are really inside `folders`, wherever links lead. */
function staysInside(request: Extract<ToolRequest, { tool: "run" }>, folders: readonly string[]): boolean {
  const real = realFolders(folders);
  return [".", ...fileArguments(request.command)].every((file) => {
    const target = realTarget(request.cwd, file);
    return target !== undefined && isInsideAny(real, target);
  });
}

/**
 * True unless `rule` allows a command that can delete work only by the way: `Bash(git reset:*)` doesn't cover
 * `git reset --hard`, nor `Bash(find:*)` a `find -delete`. `Bash`, `Bash(rm:*)` and an exact command do.
 */
function coversDestruction(rule: PermissionRule, request: ToolRequest): boolean {
  if (request.tool !== "run" || !isDestructiveCommand(request.command)) return true;
  const { spec } = parseRule(rule);
  const prefix = spec === undefined ? undefined : rulePrefix(spec);
  return prefix === undefined || isDestructiveCommand(prefix.split(/\s+/));
}

const CHANGES_STATE_REASON = msg("It changes LarkCode's own files for this project, so LarkCode asks every time");

/**
 * Decides whether the chat may make `request`: `harnessGuard` refuses anything that would break LarkCode, then a
 * matching `deny` rule refuses it, then a matching `ask` rule asks. Changing something in LarkCode's folder for this
 * project always asks, and a command that names a file a Read rule denies is refused. Then a matching `allow` rule allows it. With no matching rule, reading inside the project, an extra
 * folder or LarkCode's folder for the project is allowed, and so is a read-only command (see `READ_ONLY_COMMANDS`)
 * whose folder and paths are all inside them, a copy from LarkCode's folder into the project, and a new folder in the
 * project; anything else asks. An `allow` rule for a wider command doesn't cover one that deletes (see
 * `coversDestruction`), and a read-only command that would print an env file asks, as it would show the user's values.
 * `commandApproval` widens that: `read-only` to every command `filesOnlyRead` knows, `all` to anything but GitHub.
 * What a recursive command finds on its way isn't looked at here (see `searchReach`).
 */
export function decidePermission(
  request: ToolRequest,
  permissions: Permissions,
  context: PermissionContext,
): PermissionDecision {
  const guard = harnessGuard(request, context);
  if (guard) return { decision: "deny", reason: guard };
  for (const list of ["deny", "ask", "allow"] as const) {
    if (list === "allow" && request.tool === "run") {
      const denied = deniedFile(request, permissions, context);
      if (denied) return { decision: "deny", reason: t`${denied} is denied to Read` };
      if (changesOwnState(request, context)) return { decision: "ask", reason: textOf(CHANGES_STATE_REASON) };
    }
    const rule = permissions[list].find(
      (r) => ruleMatches(r, request, context) && (list !== "allow" || coversDestruction(r, request)),
    );
    if (rule)
      return {
        decision: list,
        rule,
        reason: t`${list === "deny" ? t`Denied` : list === "ask" ? t`Asks` : t`Allowed`} by the rule ${rule}`,
      };
  }
  if (request.tool === "github") return decideGitHub(request, permissions);
  const approval = commandApproval(permissions, context);
  if (approval === "all") return { decision: "allow", reason: t`Every command is allowed in this project` };
  const folders = readableFolders(permissions, context);
  if (request.tool === "read") {
    return folders.some((folder) => isInside(folder, request.path))
      ? { decision: "allow", reason: t`Inside a folder LarkCode may read` }
      : { decision: "ask", reason: t`Outside the project and the extra folders` };
  }
  if (isDestructiveCommand(request.command)) {
    return { decision: "ask", reason: t`It can delete files or other work, so LarkCode asks every time` };
  }
  if (isSafeOnOwnState(request, folders, context)) {
    return { decision: "allow", reason: t`Safe to do with LarkCode's files for this project` };
  }
  if (makesProjectFolder(request, context)) {
    return { decision: "allow", reason: t`It only makes a folder in the project` };
  }
  if (onlyReadsInside(request, folders)) {
    return approval === "read-only"
      ? { decision: "allow", reason: t`Read-only commands are allowed in this project` }
      : { decision: "ask", reason: t`It only reads, in a folder LarkCode may read` };
  }
  if (!READ_ONLY_COMMANDS.includes(request.command[0] ?? "")) {
    return { decision: "ask", reason: t`Not a command LarkCode knows only reads files it may read` };
  }
  const paths = [request.cwd, ...pathArguments(request)];
  if (!paths.every((path) => isInsideAny(folders, path)) || !staysInside(request, folders)) {
    return { decision: "ask", reason: t`Reaches outside the project and the extra folders` };
  }
  if (printsEnvFile(request)) return { decision: "ask", reason: t`It could show the values in an env file` };
  return { decision: "allow", reason: t`A read-only command inside a folder LarkCode may read` };
}

/** The setting for running commands: the default is to ask, and a chat that only looks never runs just anything. */
function commandApproval(permissions: Permissions, context: PermissionContext): CommandApproval {
  const approval = permissions.commandApproval ?? "ask";
  return approval === "all" && context.isLookOnly ? "read-only" : approval;
}

/**
 * The first file a command names that a Read rule keeps the chat out of, if any: `cat` is still a read, and a wide
 * rule such as `Bash(sed:*)` doesn't open what the user denied.
 */
function deniedFile(
  request: Extract<ToolRequest, { tool: "run" }>,
  permissions: Permissions,
  context: PermissionContext,
): string | undefined {
  const targets = fileArguments(request.command).flatMap((file) => realTarget(request.cwd, file) ?? []);
  return [...pathArguments(request), ...targets].find((path) =>
    permissions.deny.some((rule) => ruleMatches(rule, { tool: "read", path }, context)),
  );
}

/**
 * True for a command `filesOnlyRead` knows, when it runs in and reads only `folders` and names no env file. `git` has
 * to run where a `.git` is: it takes settings, which can name programs to run, from any folder that looks like a
 * repository, and a project can hold one.
 */
function onlyReadsInside(request: Extract<ToolRequest, { tool: "run" }>, folders: readonly string[]): boolean {
  const files = filesOnlyRead(request.command);
  if (files === undefined) return false;
  if (request.command[0] === "git" && !existsSync(join(request.cwd, ".git"))) return false;
  const real = realFolders(folders);
  return [".", ...files].every((file) => {
    const target = realTarget(request.cwd, file);
    return target !== undefined && isInsideAny(real, target) && !isEnvPath(file) && !isEnvPath(target);
  });
}

/** True for a command that only reads, so running it needs no checkpoint. */
export function isReadOnlyCommand(command: readonly string[]): boolean {
  return READ_ONLY_COMMANDS.includes(command[0] ?? "") || filesOnlyRead(command) !== undefined;
}

/** Every folder the chat may read without asking, as named and as it really is: any can be behind a link. */
export function readableFolders(permissions: Permissions, context: PermissionContext): string[] {
  const folders = [
    ...workingDirectories(permissions, context),
    ...stateFolders(context.projectRoot),
    ...(context.readableFolders ?? []),
  ];
  return [...new Set([...folders, ...realFolders(folders)])];
}

/** Where `folders` really are, leaving out any that can't be told, such as a link that goes round. */
function realFolders(folders: readonly string[]): string[] {
  return folders.flatMap((folder) => realTarget(folder, ".") ?? []);
}

/**
 * The default for a GitHub request no rule matched: reading an attached repository goes ahead and any other asks;
 * writing follows `githubWrite` (off unless the user turned it on).
 */
function decideGitHub(request: Extract<ToolRequest, { tool: "github" }>, permissions: Permissions): PermissionDecision {
  if (request.access === "read") {
    const attached = permissions.repositories.some(
      (entry) => repositoryName(entry).toLowerCase() === request.repository.toLowerCase(),
    );
    return attached
      ? { decision: "allow", reason: t`A repository attached to the chat` }
      : { decision: "ask", reason: t`Not a repository attached to the chat` };
  }
  switch (permissions.githubWrite ?? "off") {
    case "allow":
      return { decision: "allow", reason: t`Writing to GitHub is allowed` };
    case "ask":
      return { decision: "ask", reason: t`Writing to GitHub asks first` };
    default:
      return {
        decision: "deny",
        reason: t`writing to GitHub is off. The user can turn it on in the GitHub settings (GitHub… in the app's menu)`,
      };
  }
}

/** `owner/repo` of an attached repository entry, without any `@branch`. */
export function repositoryName(entry: string): string {
  const at = entry.indexOf("@");
  return at === -1 ? entry : entry.slice(0, at);
}

/** The project and its extra folders, as absolute paths. */
export function workingDirectories(permissions: Permissions, context: PermissionContext): string[] {
  return [resolve(context.projectRoot), ...permissions.additionalDirectories.map((dir) => expandPath(dir, context))];
}

/** `path` made absolute: `~` is the home folder, and a relative path is relative to the project. */
export function expandPath(path: string, context: PermissionContext): string {
  if (path === "~") return resolve(context.home);
  if (path.startsWith("~/") || path.startsWith("~\\")) return resolve(context.home, path.slice(2));
  return resolve(context.projectRoot, path);
}

/** Whether `rule` covers `request`. */
export function ruleMatches(rule: PermissionRule, request: ToolRequest, context: PermissionContext): boolean {
  const parsed = parseRule(rule);
  if (request.tool === "github") {
    if (parsed.tool !== (request.access === "read" ? "github-read" : "github-write")) return false;
    return parsed.spec === undefined || repositoryPatternMatches(parsed.spec, request.repository);
  }
  if (parsed.tool !== request.tool) return false;
  if (parsed.spec === undefined) return true;
  if (request.tool === "read") return pathMatches(parsed.spec, request.path, context);
  const command = request.command.join(" ");
  const prefix = rulePrefix(parsed.spec);
  if (prefix === undefined) return command === parsed.spec.trim();
  return command === prefix || command.startsWith(`${prefix} `);
}

/** What a command rule for any arguments (`sed:*` or `sed *`) starts with, or undefined for one exact command. */
function rulePrefix(spec: string): string | undefined {
  return /^(.*\S)\s*[: ]\*$/s.exec(spec.trim())?.[1];
}

const RULE_TOOLS = { Read: "read", Bash: "run", GitHub: "github-read", GitHubWrite: "github-write" } as const;

function parseRule(rule: PermissionRule): {
  tool: (typeof RULE_TOOLS)[keyof typeof RULE_TOOLS];
  spec: string | undefined;
} {
  const open = rule.indexOf("(");
  const name = (open === -1 ? rule : rule.slice(0, open)) as keyof typeof RULE_TOOLS;
  return { tool: RULE_TOOLS[name], spec: open === -1 ? undefined : rule.slice(open + 1, -1) };
}

/** Whether `owner/repo` matches `spec`: the same name (any case), or a pattern with `*` such as `owner/*`. */
function repositoryPatternMatches(spec: string, repository: string): boolean {
  const pattern = repositoryName(spec.trim()).toLowerCase();
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${source}$`).test(repository.toLowerCase());
}

/** Whether `path` is what `spec` names. Requests are on real paths, so a rule on a link covers what it leads to. */
function pathMatches(spec: string, path: string, context: PermissionContext): boolean {
  const pattern = expandPath(spec, context);
  const patterns = [pattern, realPattern(pattern)];
  if (!/[*?]/.test(spec)) return isInsideAny(patterns, path);
  return patterns.some((p) => globToRegExp(p).test(path));
}

/** `pattern` with links followed in the folders before its first wildcard. */
function realPattern(pattern: string): string {
  const parts = pattern.split(sep);
  const wildcard = parts.findIndex((part) => /[*?]/.test(part));
  const fixed = wildcard === -1 ? parts : parts.slice(0, wildcard);
  const folder = fixed.join(sep) || sep;
  return join(realTarget(folder, ".") ?? folder, ...parts.slice(fixed.length));
}

/**
 * `*` matches within one folder name, `**` across folders, `?` one character, and a trailing `/**` also matches the
 * folder itself. Either slash matches, for Windows paths.
 */
function globToRegExp(pattern: string): RegExp {
  const slash = "[\\\\/]";
  const notSlash = "[^\\\\/]";
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern.charAt(i);
    if (char === "*" && pattern.charAt(i + 1) === "*") {
      source += ".*";
      i += 1;
    } else if (char === "*") source += `${notSlash}*`;
    else if (char === "?") source += notSlash;
    else if (char === "/" || char === "\\") source += slash;
    else source += char.replace(/[.+^${}()|[\]]/g, "\\$&");
  }
  const tail = `${slash}.*`;
  if (source.endsWith(tail)) source = `${source.slice(0, -tail.length)}(?:${tail})?`;
  return new RegExp(`^${source}$`, process.platform === "win32" ? "i" : "");
}

/** The arguments of a command that look like paths (not options), made absolute against its folder. */
function pathArguments(request: Extract<ToolRequest, { tool: "run" }>): string[] {
  return request.command.slice(1).flatMap((arg) => {
    const value = arg.startsWith("-") ? (arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : "") : arg;
    return value === "" ? [] : [resolve(request.cwd, value)];
  });
}

/**
 * What "always allow" remembers for `request`, so the same kind of request goes ahead next time: the folder it
 * reached outside the working folders, and for a command that isn't read-only, a rule for that command and its
 * subcommand (`Bash(git status:*)`, `Bash(make:*)`), or for exactly that command when more would allow anything
 * (`Bash(node build.mjs)`, see `needsExactRule`). Nothing for a command that can delete files
 * (`isDestructiveCommand`) or changes LarkCode's own files, which asks every time.
 */
export function alwaysAllowFor(
  request: ToolRequest,
  permissions: Permissions,
  context: PermissionContext,
): { rules: PermissionRule[]; directories: string[] } {
  if (request.tool === "github") {
    return {
      rules: [`${request.access === "read" ? "GitHub" : "GitHubWrite"}(${request.repository})`],
      directories: [],
    };
  }
  const working = workingDirectories(permissions, context);
  const folders = [...working, ...realFolders(working)];
  const own = stateFolders(context.projectRoot);
  const outside = (path: string) => !isInsideAny([...folders, ...own], path);
  if (request.tool === "read") {
    return { rules: [], directories: outside(request.path) ? [request.path] : [] };
  }
  if (isDestructiveCommand(request.command) || changesOwnState(request, context)) return { rules: [], directories: [] };
  const [program, second] = request.command;
  if (program === undefined) return { rules: [], directories: [] };
  const isReadOnly = READ_ONLY_COMMANDS.includes(program);
  const isExact = !isReadOnly && needsExactRule(request.command);
  if (isExact && !canBeExactRule(request.command)) return { rules: [], directories: [] };
  // A link inside the working folders leads to the folder that has to be allowed.
  const targets = isReadOnly
    ? fileArguments(request.command).flatMap((file) => realTarget(request.cwd, file) ?? [])
    : [];
  const real = readableFolders(permissions, context);
  const linked = targets.filter((path) => !isInsideAny(real, path));
  const directories = [
    ...[request.cwd, ...pathArguments(request)].filter(outside).map((p) => (p === request.cwd ? p : dirname(p))),
    ...linked.map((path) => dirname(path)),
  ];
  const words =
    second !== undefined && !second.startsWith("-") && !/[\\/.]/.test(second) ? [program, second] : [program];
  const rule = isExact ? `Bash(${request.command.join(" ")})` : `Bash(${words.join(" ")}:*)`;
  return { rules: isReadOnly ? [] : [rule], directories: [...new Set(directories)] };
}

/** One thing "always allow" can save: rules and folders, or how commands are approved from now on. */
export interface AlwaysAllow {
  rules: PermissionRule[];
  directories: string[];
  commandApproval?: CommandApproval;
}

/**
 * The choices of "always allow" for `request`, narrowest first: what `alwaysAllowFor` remembers, the program with any
 * arguments (`Bash(sed:*)`), and, for a command that only reads, every command that does. That last one takes the place
 * of a rule for exactly the command, which would hardly ever match again. Empty for a request that asks every time.
 */
export function alwaysAllowChoices(
  request: ToolRequest,
  permissions: Permissions,
  context: PermissionContext,
): AlwaysAllow[] {
  const narrow = alwaysAllowFor(request, permissions, context);
  const choices: AlwaysAllow[] = narrow.rules.length > 0 || narrow.directories.length > 0 ? [narrow] : [];
  if (request.tool !== "run") return choices;
  const [program = ""] = request.command;
  if (isDestructiveCommand(request.command) || changesOwnState(request, context)) return [];
  if (READ_ONLY_COMMANDS.includes(program)) return choices;
  const onlyReads = onlyReadsInside(request, readableFolders(permissions, context));
  const rule = `Bash(${program}:*)`;
  if (/^\S+$/.test(program) && !runsAsAdministrator(program) && !narrow.rules.includes(rule)) {
    const wide = { rules: [rule], directories: narrow.directories };
    if (onlyReads && needsExactRule(request.command)) choices.splice(0, 1, wide);
    else choices.push(wide);
  }
  if (onlyReads) choices.push({ rules: [], directories: [], commandApproval: "read-only" });
  return choices;
}

/** The longest command "always allow" remembers word for word: the user has to be able to read it on the card. */
const MAX_EXACT_RULE_CHARS = 200;

/**
 * Whether a rule can stand for exactly `command`. A rule is the words joined by spaces, so an argument with a space in
 * it would match other commands too; one that ends in `:*` or ` *` would be a prefix.
 */
function canBeExactRule(command: readonly string[]): boolean {
  const text = command.join(" ");
  return (
    command.every((arg) => /^\S+$/.test(arg)) && rulePrefix(text) === undefined && text.length <= MAX_EXACT_RULE_CHARS
  );
}

/** Where the permissions file is kept: `permissions.json` in the user's LarkCode folder (see `userConfigDir`). */
export function defaultPermissionsFile(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  return join(userConfigDir(env, platform, home), "permissions.json");
}

/** Which rules to change: every project's, or one project's. */
export type PermissionScope = { kind: "global" } | { kind: "project"; projectRoot: string };

/** The permissions file (see `PermissionsFileSchema`). */
export class PermissionStore {
  constructor(readonly path: string) {}

  /** The rules that apply in `projectRoot`: every project's rules, then that project's own. */
  async forProject(projectRoot: string): Promise<Permissions> {
    const file = await this.read();
    const own = file.projects[resolve(projectRoot)] ?? emptyPermissions();
    return {
      allow: [...file.global.allow, ...own.allow],
      ask: [...file.global.ask, ...own.ask],
      deny: [...file.global.deny, ...own.deny],
      additionalDirectories: [...file.global.additionalDirectories, ...own.additionalDirectories],
      repositories: [...new Set([...file.global.repositories, ...own.repositories])],
      ...withGitHubWrite(own.githubWrite ?? file.global.githubWrite),
      ...withCommandApproval(own.commandApproval ?? file.global.commandApproval),
    };
  }

  /** The rules saved for `scope` alone. */
  async rulesFor(scope: PermissionScope): Promise<Permissions> {
    const file = await this.read();
    return scope.kind === "global" ? file.global : (file.projects[resolve(scope.projectRoot)] ?? emptyPermissions());
  }

  /**
   * Adds rules to a list, folders to the extra folders and repositories to the attached ones of `scope`, skipping any
   * it has already.
   */
  async add(
    scope: PermissionScope,
    additions: {
      list?: PermissionList;
      rules?: readonly PermissionRule[];
      directories?: readonly string[];
      repositories?: readonly string[];
    },
  ): Promise<void> {
    await this.update(scope, (current) => {
      const list = additions.list ?? "allow";
      return {
        ...current,
        [list]: [...new Set([...current[list], ...(additions.rules ?? []).map((r) => PermissionRuleSchema.parse(r))])],
        additionalDirectories: [...new Set([...current.additionalDirectories, ...(additions.directories ?? [])])],
        repositories: [...new Set([...current.repositories, ...(additions.repositories ?? [])])],
      };
    });
  }

  /** Sets whether the chat may write to GitHub in `scope`; undefined takes a project's own setting away. */
  async setGitHubWrite(scope: PermissionScope, access: GitHubWriteAccess | undefined): Promise<void> {
    await this.update(scope, ({ githubWrite: _old, ...current }) => ({ ...current, ...withGitHubWrite(access) }));
  }

  /** Sets which commands the chat runs without asking in `scope`. */
  async setCommandApproval(scope: PermissionScope, approval: CommandApproval): Promise<void> {
    await this.update(scope, (current) => ({ ...current, commandApproval: approval }));
  }

  /**
   * Takes `entry` (a rule or a folder) out of every list of `scope`.
   * @returns whether it was there.
   */
  async remove(scope: PermissionScope, entry: string): Promise<boolean> {
    let isRemoved = false;
    await this.update(scope, (current) => {
      const without = (values: readonly string[]) => {
        const kept = values.filter((value) => value !== entry);
        if (kept.length !== values.length) isRemoved = true;
        return kept;
      };
      return {
        ...current,
        allow: without(current.allow),
        ask: without(current.ask),
        deny: without(current.deny),
        additionalDirectories: without(current.additionalDirectories),
        repositories: without(current.repositories),
      };
    });
    return isRemoved;
  }

  private async update(scope: PermissionScope, change: (current: Permissions) => Permissions): Promise<void> {
    const file = await this.read();
    const next: PermissionsFile =
      scope.kind === "global"
        ? { ...file, global: change(file.global) }
        : {
            ...file,
            projects: {
              ...file.projects,
              [resolve(scope.projectRoot)]: change(file.projects[resolve(scope.projectRoot)] ?? emptyPermissions()),
            },
          };
    await atomicWrite(this.path, `${JSON.stringify(PermissionsFileSchema.parse(next), null, 2)}\n`);
  }

  private async read(): Promise<PermissionsFile> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return PermissionsFileSchema.parse({ version: 1 });
      throw err;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    const parsed = PermissionsFileSchema.safeParse(json);
    if (!parsed.success) {
      const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`);
      throw new LarkCodeError(
        t`${this.path} is invalid (${problems.join("; ")}). Fix it, or delete it to start over.`,
        {
          cause: parsed.error,
        },
      );
    }
    return parsed.data;
  }
}

function withGitHubWrite(access: GitHubWriteAccess | undefined): { githubWrite?: GitHubWriteAccess } {
  return access === undefined ? {} : { githubWrite: access };
}

function withCommandApproval(approval: CommandApproval | undefined): { commandApproval?: CommandApproval } {
  return approval === undefined ? {} : { commandApproval: approval };
}
