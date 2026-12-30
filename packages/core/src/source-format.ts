import { spawn } from "node:child_process";
import { dirname } from "node:path/posix";
import type { GitHelper } from "./git.js";

/** A formatter that takes longer than this is stopped, and the file stays as it is. */
const FORMAT_TIMEOUT_MS = 10_000;

/** What a Cargo package without an `edition` has. */
const DEFAULT_RUST_EDITION = "2015";

/** Formats one file's text as its language's own formatter does; undefined when it can't. */
export type SourceFormatter = (path: string, content: string) => Promise<string | undefined>;

/**
 * Formats files in languages with one formatter that everybody uses and that comes with the language (Rust, Go). A model
 * can't run it, so chunks failed `cargo fmt --check` over a line break and went back for it. Undefined when the program
 * isn't there or can't read the file, which the build then reports better.
 */
export function sourceFormatter(git: Pick<GitHelper, "cwd" | "tryShowFile">, sha: string): SourceFormatter {
  return async (path, content) => {
    if (path.endsWith(".go")) return throughProgram("gofmt", [], content, git.cwd);
    if (!path.endsWith(".rs")) return undefined;
    return throughProgram("rustfmt", ["--edition", await rustEdition(git, sha, path)], content, git.cwd);
  };
}

/** The edition of the package `path` is in: rustfmt reads it from no Cargo.toml when it gets a file's text. */
async function rustEdition(git: Pick<GitHelper, "tryShowFile">, sha: string, path: string): Promise<string> {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const manifest = await git.tryShowFile(sha, folder === "." ? "Cargo.toml" : `${folder}/Cargo.toml`);
    // `edition.workspace = true` has none, so the search goes on to the workspace's own.
    const edition = /^\s*edition\s*=\s*"(\d{4})"/m.exec(manifest ?? "")?.[1];
    if (edition !== undefined) return edition;
    if (folder === ".") return DEFAULT_RUST_EDITION;
  }
}

function throughProgram(
  program: string,
  args: readonly string[],
  input: string,
  cwd: string,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(program, args, { cwd, stdio: ["pipe", "pipe", "ignore"], timeout: FORMAT_TIMEOUT_MS });
    const output: Buffer[] = [];
    child.stdout.on("data", (data: Buffer) => output.push(data));
    child.on("error", () => resolve(undefined));
    child.on("close", (code) => resolve(code === 0 ? Buffer.concat(output).toString("utf8") : undefined));
    // It may end before it has read everything; its exit code tells then.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
