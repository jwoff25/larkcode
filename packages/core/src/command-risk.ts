/**
 * What a command could do beyond what the user sees on its card, judged from its words alone: whether it can delete
 * work, and whether allowing "the same command with any arguments" would allow anything at all. Pure.
 */

/**
 * Programs that delete files, or (shells) can do anything. They always ask, unless a rule says otherwise, and "always
 * allow" never remembers them: each one is the user's call, every time. Lower case, as `programName` gives them.
 */
const DESTRUCTIVE_COMMANDS: ReadonlySet<string> = new Set([
  "rm",
  "rmdir",
  "rimraf",
  "unlink",
  "shred",
  "trash",
  "del",
  "erase",
  "rd",
  "remove-item",
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "cmd",
  "powershell",
  "pwsh",
]);

/** Programs that run the command given in their arguments. */
const LAUNCHERS: ReadonlySet<string> = new Set([
  "sudo",
  "doas",
  "env",
  "nice",
  "ionice",
  "nohup",
  "time",
  "timeout",
  "gtimeout",
  "xargs",
  "gxargs",
  "parallel",
  "command",
  "exec",
  "busybox",
  "toybox",
  "stdbuf",
  "setsid",
  "caffeinate",
  "chroot",
  "watch",
  "npx",
  "bunx",
  "uvx",
]);

/** True for a program that runs others as the administrator: "always allow" never offers it with any arguments. */
export function runsAsAdministrator(program: string): boolean {
  return ["sudo", "doas"].includes(programName(program));
}

/** Programs whose arguments can hold any code, reach any host or change any file. */
const ANYTHING_COMMANDS: ReadonlySet<string> = new Set([
  "deno",
  "tsx",
  "ts-node",
  "osascript",
  "awk",
  "gawk",
  "sed",
  "gsed",
  "find",
  "gfind",
  "ssh",
  "scp",
  "curl",
  "wget",
  "nc",
]);

/** Language interpreters, with any version in the name (`python3.12`). */
const INTERPRETER = /^(?:node|nodejs|python|pypy|ruby|perl|php|lua|rscript)[\d.]*$/;

/** Programs with subcommands, for which a leading option or a file says nothing about what the command does. */
const SUBCOMMAND_PROGRAMS: ReadonlySet<string> = new Set([
  "git",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "uv",
  "poetry",
  "pipenv",
  "bundle",
  "docker",
  "podman",
  "cargo",
  "go",
]);

/** Subcommands that run whatever program follows them. */
const RUNNING_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  npm: ["exec", "x"],
  pnpm: ["exec", "dlx"],
  yarn: ["exec", "dlx", "node"],
  bun: ["x"],
  uv: ["run"],
  poetry: ["run"],
  pipenv: ["run"],
  bundle: ["exec"],
  docker: ["run", "exec"],
  podman: ["run", "exec"],
};

/** The options of `git` itself that take their value as the next argument. */
const GIT_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);

/** A program's plain name: no folder, no Windows extension, lower case, as macOS and Windows ignore case. */
function programName(program: string): string {
  const name = program.split(/[\\/]/).at(-1) ?? "";
  return name.toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");
}

/**
 * True when `command` can delete files or throw work away: a program in `DESTRUCTIVE_COMMANDS`, a `git` command that
 * discards something, `find -delete`, or any of these run through another program (`sudo rm`, `find -exec rm`).
 */
export function isDestructiveCommand(command: readonly string[]): boolean {
  if (deletesItself(command)) return true;
  const [program, ...args] = command;
  if (program === undefined || !runsItsArguments(programName(program), args)) return false;
  // Where the inner command starts depends on each program's options, so any word may start it.
  const words = args.flatMap((arg) => arg.split(/\s+/));
  return words.some((_, i) => deletesItself(words.slice(i)));
}

function deletesItself([program, ...args]: readonly string[]): boolean {
  if (program === undefined) return false;
  const name = programName(program);
  if (DESTRUCTIVE_COMMANDS.has(name)) return true;
  if (name === "find" || name === "gfind") return args.includes("-delete");
  return name === "git" && discardsWork(args);
}

function runsItsArguments(name: string, args: readonly string[]): boolean {
  if (LAUNCHERS.has(name)) return true;
  if (name === "find" || name === "gfind") return args.some((arg) => /^-(?:exec|ok)(?:dir)?$/.test(arg));
  return args.some((arg) => RUNNING_SUBCOMMANDS[name]?.includes(arg));
}

/** Whether `git` with `args` deletes files, branches or stashes, or overwrites changes that aren't committed. */
function discardsWork(args: readonly string[]): boolean {
  let start = 0;
  while (args[start]?.startsWith("-")) start += GIT_OPTIONS_WITH_VALUE.has(args[start] ?? "") ? 2 : 1;
  const [subcommand, ...rest] = args.slice(start);
  /** Whether a one-letter option is given, alone or among others (`-qf`). */
  const has = (letter: string) => rest.some((arg) => /^-[a-zA-Z]+$/.test(arg) && arg.includes(letter));
  const isForced = has("f") || rest.includes("--force");
  switch (subcommand) {
    case "clean":
    case "filter-branch":
    case "filter-repo":
      return true;
    case "reset":
      // git takes any unambiguous start of an option.
      return rest.some((arg) => /^--h(?:a|ar|ard)?$/.test(arg));
    case "checkout":
      return isForced || rest.some((arg) => [".", "--", ":/", "*"].includes(arg));
    case "switch":
      return isForced || rest.includes("--discard-changes");
    case "restore": {
      const onlyUnstages = (has("S") || rest.includes("--staged")) && !has("W") && !rest.includes("--worktree");
      return !onlyUnstages || rest.includes(".");
    }
    case "branch":
      return has("D") || (isForced && (has("d") || rest.includes("--delete")));
    case "tag":
      return has("d") || rest.includes("--delete");
    case "stash":
      return rest.includes("drop") || rest.includes("clear");
    case "rm":
      return !rest.includes("--cached");
    case "worktree":
      return rest.includes("remove");
    case "reflog":
      return rest.includes("expire") || rest.includes("delete");
    case "update-ref":
      return has("d");
    case "push":
      return isForced || has("d") || rest.some((arg) => /^(?:--force-|--delete$|--mirror$|--prune$|\+|:)/.test(arg));
    default:
      return false;
  }
}

/**
 * True when "always allow" may only remember exactly this command: allowing its program with any arguments would allow
 * any code (`node -e`), any deletion (`find`) or any subcommand (`git -C <folder>`).
 */
export function needsExactRule(command: readonly string[]): boolean {
  const [program = "", first = ""] = command;
  const name = programName(program);
  if (LAUNCHERS.has(name) || ANYTHING_COMMANDS.has(name) || INTERPRETER.test(name)) return true;
  return SUBCOMMAND_PROGRAMS.has(name) && (!/^\w[\w-]*$/.test(first) || runsItsArguments(name, command.slice(1)));
}
