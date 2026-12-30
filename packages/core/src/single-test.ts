import type { Command } from "@larkcode/schema";
import type { CheckWorktree } from "./checks.js";
import type { GitHelper } from "./git.js";

/** Most of a test's output a model gets back: its end, where test runners put what failed. */
const MAX_OUTPUT_CHARS = 4_000;

/** Commands that run a script of package.json, by the words before the script's name. */
const SCRIPT_RUNNER = /^(?:npm|pnpm|yarn|bun)(?: run)? (\S+)$/;

/** A script that does more than start one program, which can't be given a file safely. */
const SHELL_SYNTAX = /[&|;<>$`"'()*]|^\w+=/;

/** What a test says when its own code is at fault (a wrong import, a typo), so it shows nothing about the project. */
const BROKEN_TEST =
  /SyntaxError|ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)|does not provide an export|ModuleNotFoundError|ImportError|IndentationError|ReferenceError|NameError|No test (?:files|suite) found|no tests ran|\[(?:setup|build) failed\]|error\[E\d+\]|could not compile|no test target named/i;

/** `cargo test` ending well without having run anything: its filter matched no test. */
const NO_CARGO_TEST = /^(?![\s\S]*^running [1-9])[\s\S]*^running 0 tests$/m;

/** Flags of `cargo test` that take no value and change how the tests are built, so one test needs them too. */
const CARGO_BUILD_FLAGS: ReadonlySet<string> = new Set([
  "--release",
  "--offline",
  "--locked",
  "--frozen",
  "--all-features",
  "--no-default-features",
]);

/** A test file for one run: one of the project's, or with `content` a throwaway one that isn't kept. */
export interface SingleTest {
  path: string;
  content?: string;
}

/** What one test file did. */
export interface SingleTestRun {
  /** `broken`: the test itself couldn't run, so it says nothing about the code. */
  result: "passes" | "fails" | "broken";
  output: string;
}

/** Runs one test file on a commit, with the program the project's own test command uses. */
export type SingleTestRunner = (sha: string, test: SingleTest) => Promise<SingleTestRun>;

/** A `SingleTestRunner` for the project at `baseSha`; undefined when its test command isn't one LarkCode can narrow. */
export async function singleTestRunner(
  git: GitHelper,
  worktree: Pick<CheckWorktree, "commandFor" | "runCommandAt">,
  baseSha: string,
): Promise<SingleTestRunner | undefined> {
  const command = worktree.commandFor("test");
  if (command === undefined) return undefined;
  const narrowed = singleTestCommand(command, scriptsOf(await git.tryShowFile(baseSha, "package.json")));
  if (narrowed === undefined) return undefined;
  return async (sha, { path, content }) => {
    const at =
      content === undefined
        ? sha
        : await git.commitFiles({ base: sha, files: [{ path, content }], message: "LarkCode: a test to try" });
    const { exitCode, timedOut, output } = await worktree.runCommandAt(
      at,
      narrowed(path),
      content === undefined ? undefined : { path, content },
    );
    const shown = output.trim().slice(-MAX_OUTPUT_CHARS) || "(no output)";
    if (exitCode === 0) return { result: NO_CARGO_TEST.test(output) ? "broken" : "passes", output: shown };
    return { result: !timedOut && BROKEN_TEST.test(output) ? "broken" : "fails", output: shown };
  };
}

/**
 * How to run one test file with the program `command` runs all tests with. Pure; undefined for a program it doesn't
 * know, since guessing could run everything, or something else.
 */
export function singleTestCommand(
  command: Command,
  scripts: Readonly<Record<string, string>> = {},
): ((path: string) => Command) | undefined {
  const script = SCRIPT_RUNNER.exec(command.join(" "))?.[1];
  if (script !== undefined) {
    const text = scripts[script]?.trim();
    if (text === undefined || SHELL_SYNTAX.test(text)) return undefined;
    const words = text.split(/\s+/);
    // A script finds the programs of the project's packages by itself; a command doesn't.
    return singleTestCommand(["node", "npx"].includes(words[0] ?? "") ? words : ["npx", "--no-install", ...words]);
  }
  const at = (name: string) => command.indexOf(name);
  const upTo = (name: string) => command.slice(0, at(name) + 1);
  const flagsAfter = (name: string) => command.slice(at(name) + 1).filter((arg) => arg.startsWith("-"));
  if (at("--test") > 0 && command[0] === "node") {
    return (path) => [...upTo("--test"), ...flagsAfter("--test"), path];
  }
  if (at("vitest") >= 0) return (path) => [...upTo("vitest"), "run", path];
  if (at("unittest") > 0) return (path) => [...upTo("unittest"), path];
  for (const runner of ["jest", "pytest", "rspec"]) {
    if (at(runner) >= 0) return (path) => [...upTo(runner), path];
  }
  if (command[0] === "go" && command[1] === "test") {
    return (path) => ["go", "test", `./${path.split("/").slice(0, -1).join("/")}`];
  }
  if (command[0] === "cargo" && command[1] === "test") {
    const flags = command.slice(2).filter((arg) => CARGO_BUILD_FLAGS.has(arg));
    return (path) => ["cargo", "test", ...flags, ...cargoTarget(path)];
  }
  return undefined;
}

/**
 * What makes `cargo test` run one file: its name for a file in a package's `tests` folder, and for a code file, which
 * holds its own tests, the module it is. Pure.
 */
function cargoTarget(path: string): string[] {
  const [, folder = "", kind, inside = ""] = /^(?:(.*?)\/)?(tests|src)\/(.+?)(?:\.rs)?$/.exec(path) ?? [];
  const inPackage = folder === "" ? [] : ["--manifest-path", `${folder}/Cargo.toml`];
  if (kind === "src") {
    const modules = inside.split("/").filter((name) => !["lib", "main", "mod", "bin"].includes(name));
    return [...inPackage, ...(modules.length > 0 ? [`${modules.join("::")}::`] : [])];
  }
  // `tests/walls/main.rs` is the test target `walls`.
  const name = kind === "tests" ? inside.replace(/\/main$/, "") : path.replace(/^.*\/|\.rs$/g, "");
  return [...inPackage, "--test", name];
}

function scriptsOf(manifest: string | undefined): Record<string, string> {
  if (manifest === undefined) return {};
  try {
    const { scripts } = JSON.parse(manifest) as { scripts?: unknown };
    if (typeof scripts !== "object" || scripts === null) return {};
    return Object.fromEntries(Object.entries(scripts).filter((entry) => typeof entry[1] === "string"));
  } catch {
    // A manifest the user is in the middle of editing.
    return {};
  }
}
