import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  defaultPermissionsFile,
  formatRepoRef,
  LarkCodeError,
  PERMISSION_RULE_HELP,
  type PermissionList,
  PermissionRuleSchema,
  type PermissionScope,
  PermissionStore,
  type Permissions,
  parseRepoRef,
} from "@larkcode/core";
import { type Message, msg, t, textOf } from "@larkcode/i18n";
import { type CommandApproval, CommandApprovalSchema } from "@larkcode/schema";
import type { Io } from "./io.js";

const USAGE = msg(
  "Usage: larkcode permissions [allow|ask|deny <rule>... | add-dir <folder>... | add-repo <owner/repo>... | remove <rule|folder|repo>... | commands <ask|read-only|all>] [--global] [--project <path>]",
);

/**
 * `larkcode permissions`: shows or changes what the chat may read and run, as rules modelled on Claude Code's
 * (`Read(~/notes/**)`, `Bash(git log:*)`), kept outside every project. Rules apply to one project (the current folder,
 * or `--project`) or to all of them (`--global`). Changes that let the chat do more (allow, add-dir, remove) only run
 * on a terminal, so an agent or a script can't widen its own permissions; deny and ask can be added anywhere.
 * `commands` sets which commands run without asking when no rule says (see `CommandApprovalSchema`).
 */
export async function permissionsCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { global: { type: "boolean" }, project: { type: "string" } },
  });
  const projectRoot = resolve(io.cwd, values.project ?? ".");
  const scope: PermissionScope = values.global ? { kind: "global" } : { kind: "project", projectRoot };
  const store = new PermissionStore(defaultPermissionsFile(io.env));
  const [action, ...entries] = positionals;
  if (action === undefined) return show(store, projectRoot, io);
  if (entries.length === 0)
    throw new LarkCodeError(t`permissions ${action} needs at least one entry. ${textOf(USAGE)}`);
  const where = scope.kind === "global" ? t`every project` : projectRoot;
  switch (action) {
    case "allow":
    case "ask":
    case "deny": {
      if (action === "allow") requireTerminal(io, t`allow a rule`);
      const rules = entries.map(parseRule);
      await store.add(scope, { list: action satisfies PermissionList, rules });
      io.out(t`Added to ${action} for ${where}: ${rules.join(", ")}`);
      return 0;
    }
    case "add-dir": {
      requireTerminal(io, t`add a folder`);
      const directories = entries.map((dir) => (dir.startsWith("~") || isAbsolute(dir) ? dir : resolve(io.cwd, dir)));
      await store.add(scope, { directories });
      io.out(t`The chat may now read in these folders for ${where}: ${directories.join(", ")}`);
      return 0;
    }
    case "add-repo": {
      requireTerminal(io, t`attach a repository`);
      const repositories = entries.map((entry) => formatRepoRef(parseRepoRef(entry)));
      await store.add(scope, { repositories });
      io.out(t`The chat may now read these GitHub repositories for ${where}: ${repositories.join(", ")}`);
      return 0;
    }
    case "commands": {
      const approval = CommandApprovalSchema.safeParse(entries[0]);
      if (!approval.success || entries.length > 1) {
        throw new LarkCodeError(t`permissions commands takes ask, read-only or all. ${textOf(USAGE)}`);
      }
      if (approval.data !== "ask") requireTerminal(io, t`run more commands without asking`);
      await store.setCommandApproval(scope, approval.data);
      io.out(t`Commands run without asking for ${where}: ${textOf(APPROVAL_TEXT[approval.data])}`);
      return 0;
    }
    case "remove": {
      requireTerminal(io, t`remove a rule`);
      let missing = 0;
      for (const entry of entries) {
        if (await store.remove(scope, entry)) io.out(t`Removed ${entry} from ${where}.`);
        else {
          missing += 1;
          io.err(t`${entry} isn't in the rules for ${where}.`);
        }
      }
      return missing === 0 ? 0 : 1;
    }
    default:
      throw new LarkCodeError(t`Unknown permissions action: ${action}. ${textOf(USAGE)}`);
  }
}

const APPROVAL_TEXT: Readonly<Record<CommandApproval, Message>> = {
  ask: msg("only simple ones that read (ask)"),
  "read-only": msg("every one that only reads (read-only)"),
  all: msg("every one, even those that delete (all)"),
};

async function show(store: PermissionStore, projectRoot: string, io: Io): Promise<number> {
  const [global, project] = await Promise.all([
    store.rulesFor({ kind: "global" }),
    store.rulesFor({ kind: "project", projectRoot }),
  ]);
  io.out(t`Permissions file: ${store.path}`);
  io.out("");
  io.out(t`Every project:`);
  printRules(global, io);
  io.out("");
  io.out(t`This project (${projectRoot}):`);
  printRules(project, io);
  io.out("");
  io.out(
    t`With no rule, the chat reads the project and the extra folders and runs read-only commands there (ls, cat, head, tail, wc, grep, ...) without asking, and reads the attached GitHub repositories. Anything else asks first; "larkcode permissions commands read-only" (or all) asks less. Writing to GitHub is off unless you turn it on ("larkcode github access ask").`,
  );
  return 0;
}

function printRules(permissions: Permissions, io: Io): void {
  const lines = [
    ["allow", permissions.allow],
    ["ask", permissions.ask],
    ["deny", permissions.deny],
    [t`extra folders`, permissions.additionalDirectories],
    [t`GitHub repositories`, permissions.repositories],
    [
      t`commands without asking`,
      permissions.commandApproval ? [textOf(APPROVAL_TEXT[permissions.commandApproval])] : [],
    ],
    [t`writing to GitHub`, permissions.githubWrite ? [permissions.githubWrite] : []],
  ] as const;
  const shown = lines.filter(([, values]) => values.length > 0);
  if (shown.length === 0) io.out("  (none)");
  for (const [label, values] of shown) io.out(`  ${label}: ${values.join(", ")}`);
}

function parseRule(rule: string): string {
  const parsed = PermissionRuleSchema.safeParse(rule);
  if (!parsed.success) {
    throw new LarkCodeError(t`${JSON.stringify(rule)} isn't a rule. ${textOf(PERMISSION_RULE_HELP)}.`);
  }
  return parsed.data;
}

function requireTerminal(io: Io, what: string): void {
  if (!io.ask) {
    throw new LarkCodeError(
      t`"larkcode permissions" only lets you ${what} in a terminal, so an agent or a script can't give itself more access.`,
    );
  }
}
