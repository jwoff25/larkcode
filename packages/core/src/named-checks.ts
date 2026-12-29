import type { Command } from "@larkcode/schema";

/** A script a chunk's check list names, as a person would run it. */
const SCRIPT_CALL = /\b(npm|pnpm|yarn|bun) (?:run )?([a-z][\w:.-]*)/g;

/** Scripts that check the project and then end: never one that starts, deploys, publishes or resets something. */
const CHECK_SCRIPT = /^(?:check|e2e|lint|smoke|test|typecheck|verify)(?:[:._-]|$)/;

/**
 * The project's own check scripts that `verify`, a chunk's "how to check it", names and `packageJson` has, but for
 * those in `known`, which run anyway. The chunk promises they pass, so LarkCode tries them before the user does.
 */
export function namedChecks(verify: string, packageJson: string | undefined, known: readonly Command[]): Command[] {
  const scripts = scriptsOf(packageJson);
  const knownCalls = new Set(known.map((command) => scriptOf(command.join(" "))));
  const calls = new Map<string, Command>();
  for (const [, manager = "", rawName = ""] of verify.matchAll(SCRIPT_CALL)) {
    const name = rawName.replace(/[.:-]+$/, "");
    if (CHECK_SCRIPT.test(name) && scripts.has(name) && !knownCalls.has(name)) calls.set(name, [manager, "run", name]);
  }
  return [...calls.values()];
}

function scriptOf(call: string): string | undefined {
  return [...call.matchAll(SCRIPT_CALL)][0]?.[2];
}

function scriptsOf(packageJson: string | undefined): ReadonlySet<string> {
  try {
    const { scripts } = JSON.parse(packageJson ?? "{}") as { scripts?: Record<string, unknown> };
    return new Set(Object.keys(scripts ?? {}));
  } catch {
    // A manifest that doesn't parse fails the build, which says so better.
    return new Set();
  }
}

/** Output that says a script couldn't do its work here, in a temporary copy next to the user's running app. */
const CANT_RUN_HERE = /EADDRINUSE|address already in use|ECONNREFUSED|is not set|missing environment variable/i;

/** Whether a named check failed because of where it ran, which says nothing about the chunk. */
export function couldNotRunHere(output: string): boolean {
  return CANT_RUN_HERE.test(output);
}
