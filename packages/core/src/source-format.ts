import { join } from "node:path";
import { dirname } from "node:path/posix";
import crossSpawn from "cross-spawn";
import type { GitHelper } from "./git.js";

/** A formatter that takes longer than this is stopped, and the file stays as it is. */
const FORMAT_TIMEOUT_MS = 10_000;

/** What a Cargo package without an `edition` has. */
const DEFAULT_RUST_EDITION = "2015";

/** Formats one file's text as its language's own formatter does; undefined when it can't. */
export type SourceFormatter = (path: string, content: string) => Promise<string | undefined>;

type Project = Pick<GitHelper, "cwd" | "tryShowFile">;
type Formatter = readonly [program: string, args: readonly string[]];

/** Formatters that come with their language and everybody uses, by file extension. */
const LANGUAGE_FORMATTERS: Readonly<Record<string, Formatter>> = {
  go: ["gofmt", []],
  zig: ["zig", ["fmt", "--stdin"]],
  tf: ["terraform", ["fmt", "-"]],
  ex: ["mix", ["format", "-"]],
  exs: ["mix", ["format", "-"]],
};

/** Files Prettier and Biome format, in projects that have them. */
const WEB_CODE = /\.(?:[cm]?[jt]sx?|css|scss|less|html|vue|json|graphql)$/;
const BIOME_CODE = /\.(?:[cm]?[jt]sx?|css|json|graphql)$/;

/**
 * Formats files with their language's formatter, where one comes with it (Rust, Go), or with the one the project itself
 * has set up (Prettier, Biome, Ruff, Black). A model can't run it, so chunks failed `cargo fmt --check` over a line break
 * and went back for it. Undefined when there is none, it isn't installed or it can't read the file, which the build then
 * reports better.
 */
export function sourceFormatter(git: Project, sha: string): SourceFormatter {
  const read = remembering((path) => git.tryShowFile(sha, path));
  return async (path, content) => {
    const formatter = await formatterFor(path, read, git.cwd);
    return formatter && throughProgram(formatter, content, git.cwd);
  };
}

async function formatterFor(path: string, read: Reader, cwd: string): Promise<Formatter | undefined> {
  if (path.endsWith(".rs")) return ["rustfmt", ["--edition", await rustEdition(read, path)]];
  if (/\.pyi?$/.test(path)) return pythonFormatter(path, read);
  if (WEB_CODE.test(path)) return webFormatter(path, read, cwd);
  return LANGUAGE_FORMATTERS[path.slice(path.lastIndexOf(".") + 1)];
}

/** Ruff or Black, when the project's pyproject.toml has settings for it: having Ruff as a linter doesn't say so. */
async function pythonFormatter(path: string, read: Reader): Promise<Formatter | undefined> {
  const settings = (await read("pyproject.toml")) ?? "";
  if (/^\[tool\.ruff\.format\b/m.test(settings)) return ["ruff", ["format", "--stdin-filename", path, "-"]];
  if (/^\[tool\.black\]/m.test(settings)) return ["black", ["--quiet", "--stdin-filename", path, "-"]];
  return undefined;
}

/** Biome or Prettier, when it is one of the project's own packages, as installed in the user's folder. */
async function webFormatter(path: string, read: Reader, cwd: string): Promise<Formatter | undefined> {
  const packages = packagesOf(await read("package.json"));
  const installed = (name: string) => join(cwd, "node_modules", ".bin", name);
  if (packages.has("@biomejs/biome")) {
    return BIOME_CODE.test(path) ? [installed("biome"), ["format", `--stdin-file-path=${path}`]] : undefined;
  }
  return packages.has("prettier") ? [installed("prettier"), ["--stdin-filepath", path]] : undefined;
}

function packagesOf(manifest: string | undefined): ReadonlySet<string> {
  try {
    const { dependencies, devDependencies } = JSON.parse(manifest ?? "{}");
    return new Set(Object.keys({ ...dependencies, ...devDependencies }));
  } catch {
    return new Set();
  }
}

/** The edition of the package `path` is in: rustfmt reads it from no Cargo.toml when it gets a file's text. */
async function rustEdition(read: Reader, path: string): Promise<string> {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const manifest = await read(folder === "." ? "Cargo.toml" : `${folder}/Cargo.toml`);
    // `edition.workspace = true` has none, so the search goes on to the workspace's own.
    const edition = /^\s*edition\s*=\s*"(\d{4})"/m.exec(manifest ?? "")?.[1];
    if (edition !== undefined) return edition;
    if (folder === ".") return DEFAULT_RUST_EDITION;
  }
}

type Reader = (path: string) => Promise<string | undefined>;

function remembering(read: Reader): Reader {
  const known = new Map<string, Promise<string | undefined>>();
  return (path) => {
    const text = known.get(path) ?? read(path);
    known.set(path, text);
    return text;
  };
}

function throughProgram([program, args]: Formatter, input: string, cwd: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = crossSpawn(program, args, { cwd, stdio: ["pipe", "pipe", "ignore"], timeout: FORMAT_TIMEOUT_MS });
    const output: Buffer[] = [];
    child.stdout?.on("data", (data: Buffer) => output.push(data));
    child.on("error", () => resolve(undefined));
    child.on("close", (code) => {
      const text = Buffer.concat(output).toString("utf8");
      // An ignored file comes back as nothing at all from some of them.
      resolve(code === 0 && (text !== "" || input.trim() === "") ? text : undefined);
    });
    // It may end before it has read everything; its exit code tells then.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
