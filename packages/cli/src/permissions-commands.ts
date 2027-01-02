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
import { type CommandApproval, CommandApprovalSchema } from "@larkcode/schema";
import type { Io } from "./io.js";

const USAGE =
  "Usage: larkcode permissions [allow|ask|deny <rule>... | add-dir <folder>... | add-repo <owner/repo>... | " +
  "remove <rule|folder|repo>... | commands <ask|read-only|all>] " +
  "[--global] [--project <path>]";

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
  if (entries.length === 0) throw new LarkCodeError(`permissions ${action} needs at least one entry. ${USAGE}`);
  const where = scope.kind === "global" ? "every project" : projectRoot;
  switch (action) {
    case "allow":
    case "ask":
    case "deny": {
      if (action === "allow") requireTerminal(io, "allow a rule");
      const rules = entries.map(parseRule);
      await store.add(scope, { list: action satisfies PermissionList, rules });
      io.out(`Added to ${action} for ${where}: ${rules.join(", ")}`);
      return 0;
    }
    case "add-dir": {
      requireTerminal(io, "add a folder");
      const directories = entries.map((dir) => (dir.startsWith("~") || isAbsolute(dir) ? dir : resolve(io.cwd, dir)));
      await store.add(scope, { directories });
      io.out(`The chat may now read in these folders for ${where}: ${directories.join(", ")}`);
      return 0;
    }
    case "add-repo": {
      requireTerminal(io, "attach a repository");
      const repositories = entries.map((entry) => formatRepoRef(parseRepoRef(entry)));
      await store.add(scope, { repositories });
      io.out(`The chat may now read these GitHub repositories for ${where}: ${repositories.join(", ")}`);
      return 0;
    }
    case "commands": {
      const approval = CommandApprovalSchema.safeParse(entries[0]);
      if (!approval.success || entries.length > 1) {
        throw new LarkCodeError(`permissions commands takes ask, read-only or all. ${USAGE}`);
      }
      if (approval.data !== "ask") requireTerminal(io, "run more commands without asking");
      await store.setCommandApproval(scope, approval.data);
      io.out(`Commands run without asking for ${where}: ${APPROVAL_TEXT[approval.data]}`);
      return 0;
    }
    case "remove": {
      requireTerminal(io, "remove a rule");
      let missing = 0;
      for (const entry of entries) {
        if (await store.remove(scope, entry)) io.out(`Removed ${entry} from ${where}.`);
        else {
          missing += 1;
          io.err(`${entry} isn't in the rules for ${where}.`);
        }
      }
      return missing === 0 ? 0 : 1;
    }
    default:
      throw new LarkCodeError(`Unknown permissions action: ${action}. ${USAGE}`);
  }
}

const APPROVAL_TEXT: Readonly<Record<CommandApproval, string>> = {
  ask: "only simple ones that read (ask)",
  "read-only": "every one that only reads (read-only)",
  all: "every one, even those that delete (all)",
};

async function show(store: PermissionStore, projectRoot: string, io: Io): Promise<number> {
  const [global, project] = await Promise.all([
    store.rulesFor({ kind: "global" }),
    store.rulesFor({ kind: "project", projectRoot }),
  ]);
  io.out(`Permissions file: ${store.path}`);
  io.out("");
  io.out("Every project:");
  printRules(global, io);
  io.out("");
  io.out(`This project (${projectRoot}):`);
  printRules(project, io);
  io.out("");
  io.out(
    "With no rule, the chat reads the project and the extra folders and runs read-only commands there (ls, cat, " +
      "head, tail, wc, grep, ...) without asking, and reads the attached GitHub repositories. Anything else asks " +
      'first; "larkcode permissions commands read-only" (or all) asks less. Writing to GitHub is off unless you turn it on ("larkcode github access ask").',
  );
  return 0;
}

function printRules(permissions: Permissions, io: Io): void {
  const lines = [
    ["allow", permissions.allow],
    ["ask", permissions.ask],
    ["deny", permissions.deny],
    ["extra folders", permissions.additionalDirectories],
    ["GitHub repositories", permissions.repositories],
    ["commands without asking", permissions.commandApproval ? [APPROVAL_TEXT[permissions.commandApproval]] : []],
    ["writing to GitHub", permissions.githubWrite ? [permissions.githubWrite] : []],
  ] as const;
  const shown = lines.filter(([, values]) => values.length > 0);
  if (shown.length === 0) io.out("  (none)");
  for (const [label, values] of shown) io.out(`  ${label}: ${values.join(", ")}`);
}

function parseRule(rule: string): string {
  const parsed = PermissionRuleSchema.safeParse(rule);
  if (!parsed.success) {
    throw new LarkCodeError(`${JSON.stringify(rule)} isn't a rule. ${PERMISSION_RULE_HELP}.`);
  }
  return parsed.data;
}

function requireTerminal(io: Io, what: string): void {
  if (!io.ask) {
    throw new LarkCodeError(
      `"larkcode permissions" only lets you ${what} in a terminal, so an agent or a script can't give itself more access.`,
    );
  }
}
