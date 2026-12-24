import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type GitHubWriteAccess, GitHubWriteAccessSchema } from "@larkcode/schema";
import { z } from "zod";
import { chatFilesDir } from "./chat-files.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { projectsDir, realPathOfNearest } from "./state-dir.js";
import { atomicWrite } from "./store.js";
import { userConfigDir } from "./user-config.js";

/** How to write a rule, for error messages. */
export const PERMISSION_RULE_HELP =
  "Write a rule as Read, Read(<path>), Bash, Bash(<command>), Bash(<prefix>:*), GitHub, GitHub(<owner>/<repo>), " +
  "GitHubWrite or GitHubWrite(<owner>/<repo>)";

/**
 * One permission rule, written as in Claude Code: `Read` (any file or folder), `Read(~/notes/**)` (a path or glob:
 * `*` within a folder name, `**` across folders; a path without either also covers everything inside it), `Bash`
 * (any command), `Bash(git status)` (exactly that command) or `Bash(npm run:*)` (that command with any arguments).
 * GitHub repositories: `GitHub` (reading any repository), `GitHub(owner/repo)` or `GitHub(owner/*)`, and
 * `GitHubWrite...` the same way for writing to them (files on a branch, pull requests, issues, comments).
 */
export const PermissionRuleSchema = z.string().regex(/^(Read|Bash|GitHub|GitHubWrite)(\(.+\))?$/, PERMISSION_RULE_HELP);
export type PermissionRule = z.infer<typeof PermissionRuleSchema>;

/**
 * What the chat may read and run without asking, modelled on Claude Code's permissions: `deny` rules win, then `ask`,
 * then `allow`. `additionalDirectories` are folders outside the project the chat may read and look around in as
 * freely as the project itself; `repositories` are GitHub repositories (`owner/repo`, or `owner/repo@branch`) it may
 * read the same way. Both are what the user attached to the chat for context. `githubWrite` is the default for
 * writing to GitHub (a project's own setting wins over every project's).
 */
export const PermissionsSchema = z.strictObject({
  allow: z.array(PermissionRuleSchema).default([]),
  ask: z.array(PermissionRuleSchema).default([]),
  deny: z.array(PermissionRuleSchema).default([]),
  additionalDirectories: z.array(z.string().min(1)).default([]),
  repositories: z.array(z.string().min(3)).default([]),
  githubWrite: GitHubWriteAccessSchema.optional(),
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
}

/**
 * Commands that only read, run without asking when they stay inside the project and the extra folders. Each is
 * checked for options that write (such as `sort -o`) by leaving those programs out altogether.
 */
export const READ_ONLY_COMMANDS: readonly string[] = ["ls", "cat", "head", "tail", "wc", "pwd", "stat", "grep", "du"];

/**
 * Programs that delete files, or (shells) can do anything. They always ask, unless a rule says otherwise, and "always
 * allow" never remembers them: each one is the user's call, every time.
 */
export const DESTRUCTIVE_COMMANDS: readonly string[] = [
  "rm",
  "rmdir",
  "unlink",
  "shred",
  "trash",
  "del",
  "erase",
  "rd",
  "Remove-Item",
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
];

/** True when `command` is in `DESTRUCTIVE_COMMANDS` or is a `git` command that throws work away. */
export function isDestructiveCommand(command: readonly string[]): boolean {
  const [program, subcommand] = command;
  if (program === undefined) return false;
  if (DESTRUCTIVE_COMMANDS.includes(program)) return true;
  if (program !== "git") return false;
  if (subcommand === "clean") return true;
  if (subcommand === "reset") return command.includes("--hard");
  if (subcommand === "checkout" || subcommand === "restore") return command.includes(".");
  return false;
}

/**
 * Why `request` would break LarkCode itself, or undefined when it wouldn't: the folder that holds every project's
 * state (`projectsDir`) changes only through LarkCode (start fresh with a session action instead), so a command other
 * than a read-only one may not work in it, name anything in it or delete a folder that holds it. Rules can't allow
 * these. The one exception is `cp` from this project's chat files, which is how one gets into the project.
 */
export function harnessGuard(request: ToolRequest, context: PermissionContext): string | undefined {
  if (request.tool === "read" || request.tool === "github" || READ_ONLY_COMMANDS.includes(request.command[0] ?? ""))
    return undefined;
  const reason =
    "that folder holds LarkCode's own state for its projects, so the chat can't change it: use a session action to " +
    "start over";
  // The state can be behind a link (a dotfiles setup, say), and paths in a command aren't resolved.
  const states = [projectsDir(), realPathOfNearest(projectsDir())];
  const isInState = (path: string) => states.some((state) => isInside(state, path));
  const args = pathArguments(request);
  if (isInState(request.cwd)) return reason;
  const [program] = request.command;
  const chatFiles = [chatFilesDir(context.projectRoot), realPathOfNearest(chatFilesDir(context.projectRoot))];
  const isCopySource = (path: string, i: number) =>
    program === "cp" && i < args.length - 1 && chatFiles.some((dir) => isInside(dir, path));
  if (args.some((path, i) => isInState(path) && !isCopySource(path, i))) return reason;
  if (program !== undefined && DESTRUCTIVE_COMMANDS.includes(program)) {
    // A script can name it without it being an argument of its own.
    if (request.command.slice(1).some((arg) => states.some((state) => arg.includes(state)))) return reason;
    if (args.some((path) => states.some((state) => isInside(path, state)))) return reason;
  }
  return undefined;
}

/**
 * Decides whether the chat may make `request`: `harnessGuard` refuses anything that would break LarkCode, then a
 * matching `deny` rule refuses it, then a matching `ask` rule asks,
 * then a matching `allow` rule allows it. With no matching rule, reading inside the project or an extra folder is
 * allowed, and so is a read-only command (see `READ_ONLY_COMMANDS`) whose folder and paths are all inside them;
 * anything else asks.
 */
export function decidePermission(
  request: ToolRequest,
  permissions: Permissions,
  context: PermissionContext,
): PermissionDecision {
  const guard = harnessGuard(request, context);
  if (guard) return { decision: "deny", reason: guard };
  for (const list of ["deny", "ask", "allow"] as const) {
    const rule = permissions[list].find((r) => ruleMatches(r, request, context));
    if (rule)
      return {
        decision: list,
        rule,
        reason: `${list === "deny" ? "Denied" : list === "ask" ? "Asks" : "Allowed"} by the rule ${rule}`,
      };
  }
  if (request.tool === "github") return decideGitHub(request, permissions);
  // A read-only command is still a read: `cat` mustn't reach a file that Read rules keep the chat out of.
  if (request.tool === "run") {
    const denied = pathArguments(request).find((path) =>
      permissions.deny.some((rule) => ruleMatches(rule, { tool: "read", path }, context)),
    );
    if (denied) return { decision: "deny", reason: `${denied} is denied to Read` };
  }
  const folders = [...workingDirectories(permissions, context), ...(context.readableFolders ?? [])];
  if (request.tool === "read") {
    return folders.some((folder) => isInside(folder, request.path))
      ? { decision: "allow", reason: "Inside a folder LarkCode may read" }
      : { decision: "ask", reason: "Outside the project and the extra folders" };
  }
  const program = request.command[0];
  if (isDestructiveCommand(request.command)) {
    return { decision: "ask", reason: "It can delete files, so LarkCode asks every time" };
  }
  if (program === undefined || !READ_ONLY_COMMANDS.includes(program)) {
    return { decision: "ask", reason: "Not a read-only command" };
  }
  const paths = [request.cwd, ...pathArguments(request)];
  return paths.every((path) => folders.some((folder) => isInside(folder, path)))
    ? { decision: "allow", reason: "A read-only command inside a folder LarkCode may read" }
    : { decision: "ask", reason: "Reaches outside the project and the extra folders" };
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
      ? { decision: "allow", reason: "A repository attached to the chat" }
      : { decision: "ask", reason: "Not a repository attached to the chat" };
  }
  switch (permissions.githubWrite ?? "off") {
    case "allow":
      return { decision: "allow", reason: "Writing to GitHub is allowed" };
    case "ask":
      return { decision: "ask", reason: "Writing to GitHub asks first" };
    default:
      return {
        decision: "deny",
        reason: "writing to GitHub is off. The user can turn it on in the GitHub settings (GitHub… in the app's menu)",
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

/** True when `path` is `folder` or inside it. */
export function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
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
  if (parsed.spec.endsWith(":*")) {
    const prefix = parsed.spec.slice(0, -2).trim();
    return command === prefix || command.startsWith(`${prefix} `);
  }
  return command === parsed.spec.trim();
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

function pathMatches(spec: string, path: string, context: PermissionContext): boolean {
  const pattern = expandPath(spec, context);
  if (!/[*?]/.test(spec)) return isInside(pattern, path);
  return globToRegExp(pattern).test(path);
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
 * subcommand (`Bash(git status:*)`, `Bash(ls:*)`). Nothing for a command that can delete files
 * (`isDestructiveCommand`), which asks every time.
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
  const folders = workingDirectories(permissions, context);
  const outside = (path: string) => !folders.some((folder) => isInside(folder, path));
  if (request.tool === "read") {
    return { rules: [], directories: outside(request.path) ? [request.path] : [] };
  }
  if (isDestructiveCommand(request.command)) return { rules: [], directories: [] };
  const directories = [request.cwd, ...pathArguments(request)]
    .filter(outside)
    .map((path) => (path === request.cwd ? path : dirname(path)));
  const [program, second] = request.command;
  const isReadOnly = program !== undefined && READ_ONLY_COMMANDS.includes(program);
  const words =
    second !== undefined && !second.startsWith("-") && !/[\\/.]/.test(second) ? [program, second] : [program];
  return {
    rules: isReadOnly || program === undefined ? [] : [`Bash(${words.join(" ")}:*)`],
    directories: [...new Set(directories)],
  };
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
      throw new LarkCodeError(`${this.path} is invalid (${problems.join("; ")}). Fix it, or delete it to start over.`, {
        cause: parsed.error,
      });
    }
    return parsed.data;
  }
}

function withGitHubWrite(access: GitHubWriteAccess | undefined): { githubWrite?: GitHubWriteAccess } {
  return access === undefined ? {} : { githubWrite: access };
}
