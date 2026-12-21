import type { CheckOutcome } from "./checks.js";
import { type LatestVersionLookup, lowerBoundMajor, type Registry } from "./dependency-versions.js";

/** A failing check whose error comes from inside a third-party package rather than the project's own code. */
export interface DependencyCrash {
  /** The package's name as its registry knows it (for Python, the import name, which usually matches). */
  name: string;
  registry: Registry | undefined;
  /** The installed version, when the path names it (pnpm, Cargo, Go modules, gems). */
  version: string | undefined;
  /** The line that names the error. */
  error: string;
  /** The innermost line of the trace that lies inside the package. */
  frame: string;
}

interface DependencyPath {
  name: string;
  registry: Registry | undefined;
  version: string | undefined;
}

/** Where each ecosystem keeps installed packages, and how to read the package (and version) from such a path. */
const DEPENDENCY_PATHS: readonly ((path: string) => DependencyPath | undefined)[] = [
  (path) => {
    // The last node_modules wins: pnpm keeps packages in node_modules/.pnpm/<name>@<version>/node_modules/<name>.
    const all = [...path.matchAll(/node_modules[\\/]((?:@[^\\/\s]+[\\/])?[^\\/\s:()?!]+)/g)].filter(
      (m) => m[1] !== ".pnpm" && !(m[1] ?? "").startsWith(".pnpm"),
    );
    const name = all.at(-1)?.[1]?.replace(/\\/g, "/");
    if (name === undefined) return undefined;
    const escaped = name.replace("/", "+").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const version = new RegExp(`\\.pnpm[\\\\/]${escaped}@(\\d[^_\\\\/]*)`).exec(path)?.[1];
    return { name, registry: "npm", version };
  },
  (path) => {
    const match = /(?:site|dist)-packages[\\/]([A-Za-z0-9_][\w.-]*?)(?:[\\/]|\.py\b)/.exec(path);
    return match?.[1] === undefined ? undefined : { name: match[1], registry: "pypi", version: undefined };
  },
  (path) => {
    const match = /\.cargo[\\/]registry[\\/]src[\\/][^\\/]+[\\/]([A-Za-z0-9_-]+?)-(\d+\.\d+\.\d+[^\\/]*)[\\/]/.exec(
      path,
    );
    return match?.[1] === undefined ? undefined : { name: match[1], registry: "crates", version: match[2] };
  },
  (path) => {
    const match = /[\\/]pkg[\\/]mod[\\/]([^@\s]+)@(v[^\\/\s]+)[\\/]/.exec(path);
    return match?.[1] === undefined
      ? undefined
      : { name: match[1].replace(/\\/g, "/"), registry: undefined, version: match[2] };
  },
  (path) => {
    const match = /[\\/]gems[\\/]([A-Za-z0-9_.-]+?)-(\d+(?:\.\d+)+[^\\/]*)[\\/]/.exec(path);
    return match?.[1] === undefined ? undefined : { name: match[1], registry: "rubygems", version: match[2] };
  },
];

function dependencyAt(path: string): DependencyPath | undefined {
  for (const read of DEPENDENCY_PATHS) {
    const found = read(path);
    if (found) return found;
  }
  return undefined;
}

/** A source location in a stack trace or compiler message, in any of the languages LarkCode knows. */
const FRAME_PATTERNS: readonly RegExp[] = [
  // JavaScript: `at fn (/path/file.js:1:2)` or `at /path/file.js:1:2`.
  /^\s*at (?:.*? \()?(.+?):\d+:\d+\)?\s*$/,
  // Python: `File "/path/file.py", line 3, in fn`.
  /^\s*File "([^"]+)", line \d+/,
  // Rust: `--> /path/lib.rs:1:2` and `panicked at /path/lib.rs:1:2`.
  /(?:-->|panicked at)\s+(\S+\.rs):\d+:\d+/,
  // Go: a tab-indented `/path/file.go:12 +0x1d`, or a compiler error `/path/file.go:3:5: ...`.
  /^\s*(\S+\.go):\d+/,
  // Ruby: `/path/file.rb:12:in 'fn'` and `from /path/file.rb:12:in ...`.
  /^\s*(?:from\s+)?(\S+\.rb):\d+:in\b/,
];

/** Paths in a trace that are the language's own runtime, which say nothing about who is at fault. */
const RUNTIME_PATH =
  /^(?:node:|internal[\\/]|<anonymous>|<frozen |webpack[\\/]|native\b)|[\\/]lib[\\/]python\d[\d.]*[\\/](?!(?:site|dist)-packages)|[\\/]rustc[\\/]|[\\/]\.rustup[\\/]|[\\/]go[\\/]src[\\/]|[\\/]ruby[\\/]\d[\d.]*[\\/](?!gems)|^\/usr\/(?:lib|local\/lib)\/node/;

/** The line that names the error: an exception, a panic or a compiler error. */
const ERROR_LINE =
  /\b(?:[A-Z]\w*(?:Error|Exception)\b|panicked at|^panic:|^error(?:\[E\d+\])?:|^fatal error:)|Cannot read propert|is not a function|undefined method/;

/**
 * The third-party package a failing check crashed in, or undefined when the failure isn't clearly one: every source
 * location in the output's traces lies inside installed packages (node_modules, site-packages, the Cargo registry, the
 * Go module cache, gems) or the language's runtime, at least one is in a package, and the output names an error. A
 * trace that passes through the project's own code says the project called the package, so it is never blamed.
 */
export function findDependencyCrash(output: string): DependencyCrash | undefined {
  const lines = output.split("\n");
  const error = lines.map((line) => line.trim()).find((line) => ERROR_LINE.test(line));
  if (error === undefined) return undefined;
  const frames: { line: string; dependency: DependencyPath }[] = [];
  for (const line of lines) {
    const path = FRAME_PATTERNS.map((pattern) => pattern.exec(line)?.[1]).find((p) => p !== undefined);
    if (path === undefined) continue;
    const dependency = dependencyAt(path);
    if (dependency) frames.push({ line: line.trim(), dependency });
    else if (!RUNTIME_PATH.test(path)) return undefined;
  }
  // Python prints the innermost call last; the other languages print it first.
  const isPython = lines.some((line) => /^Traceback \(most recent call last\)/.test(line.trim()));
  const innermost = isPython ? frames.at(-1) : frames[0];
  if (innermost === undefined) return undefined;
  return { ...innermost.dependency, error, frame: innermost.line };
}

/** How the chunker and the user hear about a crash inside a package. */
export interface CrashVerdict {
  /** For the progress narration. */
  note: string;
  /** For the chunker, when another round could help; undefined to stop. */
  issue?: string;
  /** For the error that ends the step, when another round can't help. */
  stop?: string;
}

function describe(crash: DependencyCrash): string {
  return `${crash.name}${crash.version === undefined ? "" : ` ${crash.version}`}`;
}

/**
 * Judges a failed check that crashed inside a package (see `findDependencyCrash`), once per package and chunk: the
 * first time, the chunker hears the package is at fault and, when the registry has a newer major release than the
 * manifest asks for or the trace shows, to upgrade it; the same crash again means rewriting the chunk's code isn't
 * helping, so the step stops with a plain explanation instead of spending its remaining rounds.
 */
export class DependencyCrashWatch {
  private readonly seen = new Set<string>();

  constructor(private readonly latestVersion: LatestVersionLookup | undefined) {}

  async judge(
    outcome: Extract<CheckOutcome, { ok: false }>,
    crash: DependencyCrash,
    manifestSpec: string | undefined,
  ): Promise<CrashVerdict> {
    const what = outcome.step === "test" ? "The tests crash" : `The ${outcome.step} crashes`;
    const where = `${what} inside the package ${describe(crash)}, not in this chunk's code: ${crash.error} (${crash.frame})`;
    const latest =
      crash.registry === undefined || this.latestVersion === undefined
        ? undefined
        : await this.latestVersion(crash.registry, crash.name);
    const current = crash.version ?? manifestSpec;
    const currentMajor = current === undefined ? undefined : lowerBoundMajor(current);
    const latestMajor = latest === undefined ? undefined : Number(latest.split(".")[0]);
    const isBehind = currentMajor !== undefined && latestMajor !== undefined && latestMajor > currentMajor;
    const key = `${crash.registry ?? ""}:${crash.name}`;
    if (this.seen.has(key)) {
      return {
        note: `${where}. It crashed the same way after the chunker's fix, so I stopped rather than keep rewriting code that isn't at fault.`,
        stop:
          `${where}.\nRewriting the chunk didn't change it, so LarkCode stopped. ` +
          (isBehind
            ? `The project asks for ${current}; ${crash.name} ${latest} is out, so upgrading it is the likeliest fix.`
            : `It may be a bug in ${crash.name} or a problem reaching a service it uses (a network flake, say).`) +
          ' Try again with "Next", ask in the chat to pin another version of it or to avoid it, or check its issue tracker.',
      };
    }
    this.seen.add(key);
    const advice = isBehind
      ? `${crash.name} ${latest} is out and the project asks for ${current}: upgrade ${crash.name} in the dependency ` +
        "manifest (and the code that uses it, if its API changed)."
      : latest !== undefined
        ? `${latest} is its newest release, so upgrading won't help: work around the failing feature, or pin a ` +
          "version known to work."
        : "Upgrade it or work around the failing feature.";
    return {
      note: `${where}. I'm telling the chunker so it fixes the package rather than rewriting working code.`,
      issue:
        `${where}. If the chunk's code uses ${crash.name} the documented way, the fault is in the package: ` +
        `${advice} If the chunk passes it something wrong, fix that instead.`,
    };
  }
}
