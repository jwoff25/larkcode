import type { Command } from "@larkcode/schema";

/** Where a project names commands of its own, and how a person runs one. */
interface TaskRunner {
  /** Finds calls in a text: the program, then the task's name. */
  call: RegExp;
  /** The files that name the tasks, in the folder the project is in. */
  files: readonly string[];
  namesIn: (text: string) => Iterable<string>;
  command: (program: string, task: string) => Command;
}

const TASK_RUNNERS: readonly TaskRunner[] = [
  {
    call: /\b(npm|pnpm|yarn|bun) (?:run )?([a-z][\w:.-]*)/g,
    files: ["package.json"],
    namesIn: scriptsOf,
    command: (program, task) => [program, "run", task],
  },
  {
    call: /\b(composer) (?:run-script |run )?([a-z][\w:.-]*)/g,
    files: ["composer.json"],
    namesIn: scriptsOf,
    command: (program, task) => [program, "run-script", task],
  },
  {
    call: /\b(make) ([a-z][\w.-]*)/g,
    files: ["GNUmakefile", "makefile", "Makefile"],
    // `lint: deps`, but not `CC := gcc`.
    namesIn: (text) => [...text.matchAll(/^([\w. -]+?)\s*::?(?!=)/gm)].flatMap(([, names = ""]) => names.split(/\s+/)),
    command: (program, task) => [program, task],
  },
  {
    call: /\b(just) ([a-z][\w-]*)/g,
    files: ["justfile", "Justfile", ".justfile"],
    namesIn: (text) => [...text.matchAll(/^@?([a-z][\w-]*)[^:\n]*:(?!=)/gim)].map(([, name = ""]) => name),
    command: (program, task) => [program, task],
  },
];

/** Tasks that check the project and then end: never one that starts, deploys, publishes or resets something. */
const CHECK_TASK = /^(?:check|e2e|lint|smoke|test|typecheck|verify)(?:[:._-]|$)/;

/** A command quoted in a check list, with nothing in it that needs a shell. */
const QUOTED_COMMAND = /`([\w./@:=,+-]+(?: [\w./@:=,+-]+)*)`/g;

/** Commands of languages' own tools that only check the project, by how they start. */
const CHECK_COMMANDS: readonly RegExp[] = [
  /^cargo (?:check|clippy|test)\b/,
  /^cargo fmt .*--check\b/,
  /^go (?:vet|test)\b/,
  /^(?:(?:uv|poetry|pdm|hatch) run )?(?:python3? -m )?(?:mypy|pyright|flake8|pytest|unittest)\b/,
  /^(?:(?:uv|poetry|pdm|hatch) run )?(?:ruff check|ruff format .*--check|black .*--check)\b/,
  /^(?:mvn|\.\/mvnw|gradle|\.\/gradlew)(?: -[\w-]+| (?:check|test|verify|lint))+$/,
  /^dotnet (?:test|format .*--verify-no-changes)\b/,
  /^(?:bundle exec )?(?:rspec|rubocop)\b/,
  /^(?:\.\/)?vendor\/bin\/(?:phpunit|pest|phpstan)\b/,
  /^mix (?:test|credo|format .*--check-formatted)\b/,
  /^swift test\b/,
  /^(?:dart|flutter) (?:analyze|test)\b/,
  /^deno (?:check|lint|test)\b/,
  /^terraform (?:validate|fmt .*-check)\b/,
];

/** Options with which one of those changes files, or never ends. */
const NOT_ONLY_A_CHECK = /(?:^| )--?(?:fix|write|update|bless|watch|auto-?correct(?:-all)?|a|A|w)\b/;

/**
 * The project's own checks that `verify`, a chunk's "how to check it", names: tasks one of its files has (a script of
 * package.json, a target of a Makefile), and quoted commands of its language's tools. Those in `known` run anyway. The
 * chunk promises they pass, so LarkCode tries them before the user does. `read` gives a file of the project.
 */
export async function namedChecks(
  verify: string,
  read: (path: string) => Promise<string | undefined>,
  known: readonly Command[],
): Promise<Command[]> {
  const found = new Map<string, Command>();
  for (const runner of TASK_RUNNERS) {
    const calls = callsIn(verify, runner).filter(({ task }) => CHECK_TASK.test(task));
    if (calls.length === 0) continue;
    const texts = await Promise.all(runner.files.map(read));
    const names = new Set(texts.flatMap((text) => (text === undefined ? [] : [...runner.namesIn(text)])));
    const knownTasks = new Set(known.flatMap((command) => callsIn(command.join(" "), runner)).map(({ task }) => task));
    for (const { program, task } of calls) {
      if (names.has(task) && !knownTasks.has(task)) found.set(task, runner.command(program, task));
    }
  }
  const knownCommands = known.map((command) => command.join(" "));
  for (const [, command = ""] of verify.matchAll(QUOTED_COMMAND)) {
    if (!CHECK_COMMANDS.some((check) => check.test(command)) || NOT_ONLY_A_CHECK.test(command)) continue;
    // One that narrows a known check, such as to one file, tells nothing new.
    if (!knownCommands.some((other) => `${command} `.startsWith(`${other} `))) found.set(command, command.split(" "));
  }
  return [...found.values()];
}

function callsIn(text: string, { call }: TaskRunner): { program: string; task: string }[] {
  return [...text.matchAll(call)].map(([, program = "", task = ""]) => ({
    program,
    task: task.replace(/[.:-]+$/, ""),
  }));
}

/** The names under `scripts` in a package.json or composer.json. */
function scriptsOf(manifest: string): string[] {
  try {
    const { scripts } = JSON.parse(manifest) as { scripts?: Record<string, unknown> };
    return Object.keys(scripts ?? {});
  } catch {
    // A manifest that doesn't parse fails the build, which says so better.
    return [];
  }
}

/** Output that says a script couldn't do its work here, in a temporary copy next to the user's running app. */
const CANT_RUN_HERE =
  /EADDRINUSE|address already in use|ECONNREFUSED|connection refused|is not set|missing environment variable/i;

/** Whether a named check failed because of where it ran, which says nothing about the chunk. */
export function couldNotRunHere(output: string): boolean {
  return CANT_RUN_HERE.test(output);
}
