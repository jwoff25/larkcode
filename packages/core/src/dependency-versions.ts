import { z } from "zod";
import { runCommand } from "./checks.js";

/** The newest published version of a package, or undefined when it can't be told (offline, no npm, unknown name). */
export type LatestVersionLookup = (name: string) => Promise<string | undefined>;

/** Set to "1" to never ask the registry for versions: offline use, and the test suites. */
export const NO_REGISTRY_ENV = "LARKCODE_NO_REGISTRY";

/** How long one `npm view` may take before LarkCode stops waiting for it. */
const LOOKUP_TIMEOUT_MS = 20_000;

/** How many `npm view` processes run at once. */
const LOOKUP_CONCURRENCY = 6;

/** Options for `npmLatestVersionLookup`. */
export interface NpmLookupOptions {
  /** The folder npm runs in, so the project's `.npmrc` (registry, mirror, proxy) applies. */
  cwd: () => string;
  env: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal;
}

/**
 * Asks the project's npm for the `latest` version of each package (`npm view <name> version`), remembering answers.
 * Any failure means "unknown", never an error: the lookup only ever adds advice.
 */
export function npmLatestVersionLookup(options: NpmLookupOptions): LatestVersionLookup {
  const answers = new Map<string, Promise<string | undefined>>();
  return (name) => {
    let answer = answers.get(name);
    if (answer === undefined) {
      answer = runCommand(["npm", "view", name, "version"], {
        cwd: options.cwd(),
        env: options.env,
        timeoutMs: LOOKUP_TIMEOUT_MS,
        signal: options.signal,
      }).then(
        (result) => (result.exitCode === 0 ? parseVersion(result.output) : undefined),
        () => undefined,
      );
      answers.set(name, answer);
    }
    return answer;
  };
}

/**
 * The registry lookup a session uses: npm run in the project's folder, or none when `LARKCODE_NO_REGISTRY` is "1".
 */
export function registryLookup(options: NpmLookupOptions): LatestVersionLookup | undefined {
  return process.env[NO_REGISTRY_ENV] === "1" ? undefined : npmLatestVersionLookup(options);
}

function parseVersion(output: string): string | undefined {
  const last = output
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .findLast((line) => line !== "");
  return last !== undefined && /^\d+\.\d+\.\d+\S*$/.test(last) ? last : undefined;
}

/** A dependency a chunk adds at an older major version than the registry's current release. */
export interface OutdatedDependency {
  name: string;
  /** The version range the chunk asks for, such as `^15.1.0`. */
  range: string;
  /** The registry's `latest` version, such as `16.5.3`. */
  latest: string;
}

const ManifestSchema = z.looseObject({
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  peerDependencies: z.record(z.string(), z.unknown()).optional(),
  optionalDependencies: z.record(z.string(), z.unknown()).optional(),
});

function manifestDependencies(text: string | undefined): Map<string, string> | undefined {
  if (text === undefined) return new Map();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const manifest = ManifestSchema.safeParse(json);
  if (!manifest.success) return undefined;
  const { dependencies, devDependencies, peerDependencies, optionalDependencies } = manifest.data;
  const all = new Map<string, string>();
  for (const section of [peerDependencies, optionalDependencies, devDependencies, dependencies]) {
    for (const [name, range] of Object.entries(section ?? {})) {
      if (typeof range === "string") all.set(name, range);
    }
  }
  return all;
}

/**
 * The npm packages a change to `package.json` adds (in any dependency section), with the range each asks for.
 * Packages the manifest already had are the user's or an earlier chunk's choice and never count. A manifest that
 * can't be read adds nothing.
 */
export function addedNpmDependencies(before: string | undefined, after: string): { name: string; range: string }[] {
  const old = manifestDependencies(before);
  const now = manifestDependencies(after);
  if (old === undefined || now === undefined) return [];
  return [...now].filter(([name]) => !old.has(name)).map(([name, range]) => ({ name, range }));
}

/**
 * The major version a range starts from (`^15.1.0`, `~15.1`, `>=15`, `15.x` all give 15), or undefined for a range
 * LarkCode doesn't judge: a tag, `*`, a URL, a path, `workspace:`, or a union.
 */
export function rangeMajor(range: string): number | undefined {
  if (range.includes("||") || range.includes(" - ")) return undefined;
  const match = /^\s*(?:[~^]|>=|=)?\s*v?(\d+)(?:\.(?:\d+|x|\*))*\s*$/.exec(range.split(/\s+(?=<)/)[0] ?? "");
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * The npm packages a chunk adds at an older major version than the registry's current release. Models write the
 * versions they were trained on, which can be a major release or more behind, and an old release's bugs (a build that
 * crashes inside the framework, say) can't be fixed in the chunk's code at all.
 */
export async function outdatedAddedDependencies(
  changed: readonly { path: string; before: string | undefined; after: string }[],
  latestVersion: LatestVersionLookup,
): Promise<OutdatedDependency[]> {
  const added = changed
    .filter((file) => /(?:^|\/)package\.json$/.test(file.path) && !file.path.includes("node_modules/"))
    .flatMap((file) => addedNpmDependencies(file.before, file.after))
    .filter((dep, i, all) => all.findIndex((other) => other.name === dep.name) === i)
    .filter((dep) => rangeMajor(dep.range) !== undefined);
  const outdated: OutdatedDependency[] = [];
  for (let i = 0; i < added.length; i += LOOKUP_CONCURRENCY) {
    const batch = added.slice(i, i + LOOKUP_CONCURRENCY);
    const latest = await Promise.all(batch.map((dep) => latestVersion(dep.name)));
    batch.forEach((dep, j) => {
      const version = latest[j];
      const latestMajor = version === undefined ? undefined : Number(version.split(".")[0]);
      const major = rangeMajor(dep.range);
      if (version !== undefined && latestMajor !== undefined && major !== undefined && latestMajor > major) {
        outdated.push({ ...dep, latest: version });
      }
    });
  }
  return outdated;
}

/** `next ^15.1.0 (newest 16.5.3), vitest ^2.1.8 (newest 4.0.1)`. */
export function outdatedList(outdated: readonly OutdatedDependency[]): string {
  return outdated.map((dep) => `${dep.name} ${dep.range} (newest ${dep.latest})`).join(", ");
}

/** What the chunker is told when its chunk adds packages at old major versions. */
export function outdatedDependencyIssue(outdated: readonly OutdatedDependency[]): string {
  return (
    `This chunk adds packages at an older major version than their current release: ${outdatedList(outdated)}. ` +
    "A new dependency should start on its current release: an old one's bugs, such as a build that crashes inside " +
    "the package, can't be fixed in the chunk's code. Change these to the newest versions in package.json, and " +
    "update the code that uses them where their API changed, unless the spec asks for the older version or another " +
    "package needs it. Keep the rest of the chunk as it was."
  );
}
