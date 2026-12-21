import { z } from "zod";
import { runCommand } from "./checks.js";

/** A package registry LarkCode can ask for current versions. */
export type Registry = "npm" | "pypi" | "crates" | "rubygems" | "packagist" | "maven";

/** The newest published version of a package, or undefined when it can't be told (offline, no npm, unknown name). */
export type LatestVersionLookup = (registry: Registry, name: string) => Promise<string | undefined>;

/** Set to "1" to never ask a registry for versions: offline use, and the test suites. */
export const NO_REGISTRY_ENV = "LARKCODE_NO_REGISTRY";

/** How long one lookup may take before LarkCode stops waiting for it. */
const LOOKUP_TIMEOUT_MS = 20_000;

/** How many lookups run at once. */
const LOOKUP_CONCURRENCY = 6;

/** Sent to registries that ask clients to name themselves (crates.io refuses requests without it). */
const USER_AGENT = "LarkCode dependency check (https://github.com/jwoff25/larkcode)";

/** Options for `registryLookup`. */
export interface RegistryLookupOptions {
  /** The folder npm runs in, so the project's `.npmrc` (registry, mirror, proxy) applies. */
  cwd: () => string;
  env: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal;
}

/**
 * The lookup a session uses, remembering answers: npm through the project's own npm (`npm view <name> version`),
 * PyPI, crates.io, RubyGems and Packagist through their JSON APIs, and Maven Central through `maven-metadata.xml`
 * (names there are `group:artifact`). Any failure means "unknown", never an error: the lookup only
 * ever adds advice. None at all when `LARKCODE_NO_REGISTRY` is "1".
 */
export function registryLookup(options: RegistryLookupOptions): LatestVersionLookup | undefined {
  if (process.env[NO_REGISTRY_ENV] === "1") return undefined;
  const answers = new Map<string, Promise<string | undefined>>();
  return (registry, name) => {
    const key = `${registry}:${name}`;
    let answer = answers.get(key);
    if (answer === undefined) {
      answer = (registry === "npm" ? npmLatest(name, options) : httpLatest(registry, name, options.signal)).catch(
        () => undefined,
      );
      answers.set(key, answer);
    }
    return answer;
  };
}

async function npmLatest(name: string, options: RegistryLookupOptions): Promise<string | undefined> {
  const result = await runCommand(["npm", "view", name, "version"], {
    cwd: options.cwd(),
    env: options.env,
    timeoutMs: LOOKUP_TIMEOUT_MS,
    signal: options.signal,
  });
  if (result.exitCode !== 0) return undefined;
  const last = result.output
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .findLast((line) => line !== "");
  return asVersion(last);
}

const PypiSchema = z.object({ info: z.object({ version: z.string() }) });
const CratesSchema = z.object({ crate: z.object({ max_stable_version: z.string().nullable().optional() }) });
const RubyGemsSchema = z.object({ version: z.string() });
const PackagistSchema = z.object({
  packages: z.record(z.string(), z.array(z.object({ version: z.string() }))),
});

/** A release version: digits and dots, with the suffixes Java libraries put on releases (`.Final`, `-jre`). */
const STABLE_VERSION = /^v?\d+(?:\.\d+)*(?:[.-](?:RELEASE|Final|GA|jre|android))?$/i;

/** Compares two versions by their numbers: negative when `a` is older. */
function compareVersions(a: string, b: string): number {
  const numbers = (v: string) => (v.match(/\d+/g) ?? []).map(Number);
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The newest release among `versions`, ignoring alphas, betas, release candidates and snapshots. */
function newestStable(versions: readonly string[]): string | undefined {
  return versions
    .filter((v) => STABLE_VERSION.test(v))
    .sort(compareVersions)
    .at(-1);
}

async function httpLatest(
  registry: Exclude<Registry, "npm">,
  name: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const encoded = encodeURIComponent(name);
  const [group = "", artifact = ""] = name.split(":");
  if (registry === "maven" && (!/^[\w.-]+$/.test(group) || !/^[\w.-]+$/.test(artifact))) return undefined;
  if (registry === "packagist" && !/^[\w.-]+\/[\w.-]+$/.test(name)) return undefined;
  const url = {
    pypi: `https://pypi.org/pypi/${encoded}/json`,
    crates: `https://crates.io/api/v1/crates/${encoded}`,
    rubygems: `https://rubygems.org/api/v1/versions/${encoded}/latest.json`,
    packagist: `https://repo.packagist.org/p2/${name.toLowerCase()}.json`,
    maven: `https://repo1.maven.org/maven2/${group.replaceAll(".", "/")}/${artifact}/maven-metadata.xml`,
  }[registry];
  const timeout = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
  });
  if (!response.ok) return undefined;
  if (registry === "maven") {
    const xml = await response.text();
    const versions = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1] ?? "");
    return asVersion(newestStable(versions));
  }
  const json: unknown = await response.json();
  if (registry === "packagist") {
    const releases = PackagistSchema.safeParse(json).data?.packages[name.toLowerCase()] ?? [];
    return asVersion(newestStable(releases.map((release) => release.version)));
  }
  if (registry === "pypi") return asVersion(PypiSchema.safeParse(json).data?.info.version);
  if (registry === "crates") return asVersion(CratesSchema.safeParse(json).data?.crate.max_stable_version ?? undefined);
  return asVersion(RubyGemsSchema.safeParse(json).data?.version);
}

function asVersion(text: string | undefined): string | undefined {
  return text !== undefined && /^v?\d+(?:\.\d+)*\S*$/.test(text) ? text.replace(/^v/, "") : undefined;
}

/** A dependency a manifest asks for. */
export interface Requirement {
  registry: Registry;
  name: string;
  /** The version requirement as written, such as `^15.1.0`, `>=4.2,<5` or `~> 7.1`. */
  spec: string;
}

/** A dependency a chunk adds at an older major version than the registry's current release. */
export interface OutdatedDependency extends Requirement {
  /** The registry's newest stable version, such as `16.5.3`. */
  latest: string;
  /** The manifest that asks for it. */
  manifest: string;
}

/** Which registry a manifest's packages come from, by its file name. */
export function manifestRegistry(path: string): Registry | undefined {
  const parts = path.split("/");
  if (parts.includes("node_modules")) return undefined;
  const name = parts.at(-1) ?? "";
  if (name === "package.json") return "npm";
  if (name === "pyproject.toml" || /requirements[\w.-]*\.txt$/i.test(name)) return "pypi";
  if (name === "Cargo.toml") return "crates";
  if (name === "Gemfile") return "rubygems";
  if (name === "composer.json") return "packagist";
  if (name === "pom.xml" || name === "build.gradle" || name === "build.gradle.kts") return "maven";
  return undefined;
}

/**
 * The packages a manifest asks for, by name, or undefined when it can't be read with confidence. A package with no
 * version requirement maps to "".
 */
export function manifestRequirements(path: string, text: string): Map<string, string> | undefined {
  switch (manifestRegistry(path)) {
    case "npm":
      return npmRequirements(text);
    case "pypi":
      return path.endsWith(".toml") ? pyprojectRequirements(text) : requirementsTxt(text);
    case "crates":
      return cargoRequirements(text);
    case "rubygems":
      return gemfileRequirements(text);
    case "packagist":
      return composerRequirements(text);
    case "maven":
      return path.endsWith("pom.xml") ? pomRequirements(text) : gradleRequirements(text);
    default:
      return undefined;
  }
}

const PackageJsonSchema = z.looseObject({
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  peerDependencies: z.record(z.string(), z.unknown()).optional(),
  optionalDependencies: z.record(z.string(), z.unknown()).optional(),
});

function npmRequirements(text: string): Map<string, string> | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const manifest = PackageJsonSchema.safeParse(json);
  if (!manifest.success) return undefined;
  const { dependencies, devDependencies, peerDependencies, optionalDependencies } = manifest.data;
  const all = new Map<string, string>();
  for (const section of [dependencies, devDependencies, peerDependencies, optionalDependencies]) {
    for (const [name, range] of Object.entries(section ?? {})) {
      if (typeof range === "string" && !all.has(name)) all.set(name, range);
    }
  }
  return all;
}

/** PEP 503 normalisation, so `PyYAML` and `pyyaml` are one package. */
function pythonName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

/** One PEP 508 requirement (`Django[argon2]>=4.2,<5; python_version >= "3.10"`) as name and version spec. */
function pep508(line: string): [string, string] | undefined {
  if (line.includes("://")) return undefined;
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([^;@#]*)/.exec(line);
  if (match?.[1] === undefined) return undefined;
  return [pythonName(match[1]), (match[2] ?? "").trim()];
}

function requirementsTxt(text: string): Map<string, string> {
  const all = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (/^\s*(?:#|-|$)/.test(line)) continue;
    const requirement = pep508(line);
    if (requirement) all.set(...requirement);
  }
  return all;
}

function pyprojectRequirements(text: string): Map<string, string> {
  const all = new Map<string, string>();
  // PEP 621 / uv / PDM: requirement strings in dependency arrays.
  for (const array of text.matchAll(/^\s*[\w-]*dependencies\s*=\s*\[([\s\S]*?)\]/gim)) {
    for (const item of (array[1] ?? "").matchAll(/["']([^"']+)["']/g)) {
      const requirement = pep508(item[1] ?? "");
      if (requirement) all.set(...requirement);
    }
  }
  // Poetry: `name = "^1.2"` or `name = { version = "^1.2", ... }` under [tool.poetry.*dependencies].
  for (const [name, spec] of tomlTableEntries(text, /^tool\.poetry\.(?:[\w-]+\.)*dependencies$/)) {
    if (name !== "python") all.set(pythonName(name), spec);
  }
  return all;
}

function cargoRequirements(text: string): Map<string, string> {
  const all = new Map<string, string>();
  const tables = /^(?:workspace\.|target\.[^\]]+\.)?(?:dev-|build-)?dependencies$/;
  for (const [name, spec] of tomlTableEntries(text, tables)) all.set(name, spec);
  // `[dependencies.serde]` with `version = "1"` on a line of its own.
  let current: string | undefined;
  for (const line of text.split("\n")) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line)?.[1]?.trim();
    if (header !== undefined) {
      current = /^(?:workspace\.|target\.[^\]]+\.)?(?:dev-|build-)?dependencies\.([\w-]+)$/.exec(header)?.[1];
      if (current !== undefined) all.set(current, "");
      continue;
    }
    const version = /^\s*version\s*=\s*["']([^"']*)["']/.exec(line)?.[1];
    if (current !== undefined && version !== undefined) all.set(current, version);
  }
  return all;
}

/**
 * The `key = "spec"` and `key = { version = "spec", ... }` entries of the TOML tables whose names match `table`. A
 * path, git or workspace dependency has no version and maps to "".
 */
function tomlTableEntries(text: string, table: RegExp): [string, string][] {
  const entries: [string, string][] = [];
  let inTable = false;
  for (const line of text.split("\n")) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line)?.[1];
    if (header !== undefined) {
      inTable = table.test(header.trim());
      continue;
    }
    if (!inTable) continue;
    const entry = /^\s*["']?([A-Za-z0-9_][\w-]*)["']?\s*=\s*(.+?)\s*(?:#.*)?$/.exec(line);
    if (entry?.[1] === undefined) continue;
    const value = entry[2] ?? "";
    const plain = /^["']([^"']*)["']$/.exec(value)?.[1];
    const inline = /\bversion\s*=\s*["']([^"']*)["']/.exec(value)?.[1];
    entries.push([entry[1], plain ?? inline ?? ""]);
  }
  return entries;
}

function gemfileRequirements(text: string): Map<string, string> {
  const all = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^\s*gem\s+["']([\w.-]+)["']((?:\s*,\s*["'][^"']*["'])*)/.exec(line);
    if (match?.[1] === undefined) continue;
    const specs = [...(match[2] ?? "").matchAll(/["']([^"']*)["']/g)].map((m) => m[1] ?? "");
    all.set(match[1], specs.join(", "));
  }
  return all;
}

const ComposerSchema = z.looseObject({
  require: z.record(z.string(), z.unknown()).optional(),
  "require-dev": z.record(z.string(), z.unknown()).optional(),
});

function composerRequirements(text: string): Map<string, string> | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const manifest = ComposerSchema.safeParse(json);
  if (!manifest.success) return undefined;
  const all = new Map<string, string>();
  for (const section of [manifest.data.require, manifest.data["require-dev"]]) {
    for (const [name, constraint] of Object.entries(section ?? {})) {
      // php, ext-* and lib-* are the platform, not packages.
      if (typeof constraint === "string" && name.includes("/") && !all.has(name))
        all.set(name.toLowerCase(), constraint);
    }
  }
  return all;
}

/** Maven dependencies as `group:artifact`, with `${property}` versions filled in from the pom's own properties. */
function pomRequirements(text: string): Map<string, string> {
  const properties = new Map<string, string>();
  const block = /<properties>([\s\S]*?)<\/properties>/.exec(text)?.[1] ?? "";
  for (const m of block.matchAll(/<([\w.-]+)>([^<]*)<\/\1>/g)) properties.set(m[1] ?? "", (m[2] ?? "").trim());
  const all = new Map<string, string>();
  for (const dependency of text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const field = (tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(dependency[1] ?? "")?.[1]?.trim();
    const group = field("groupId");
    const artifact = field("artifactId");
    if (group === undefined || artifact === undefined) continue;
    const version = (field("version") ?? "").replace(/^\$\{([^}]+)\}$/, (_, key: string) => properties.get(key) ?? "");
    all.set(`${group}:${artifact}`, version.includes("${") ? "" : version);
  }
  return all;
}

/** Gradle `implementation("group:artifact:version")` lines (Groovy or Kotlin), as `group:artifact`. */
function gradleRequirements(text: string): Map<string, string> {
  const all = new Map<string, string>();
  const configuration =
    /\b(?:implementation|api|compileOnly|runtimeOnly|testImplementation|testRuntimeOnly|testCompileOnly|annotationProcessor|kapt|ksp|developmentOnly)\s*\(?\s*(?:platform\s*\(\s*)?["']([\w.-]+):([\w.-]+)(?::([^"'@:]+))?/g;
  for (const m of text.matchAll(configuration)) {
    const version = m[3] ?? "";
    all.set(`${m[1]}:${m[2]}`, version.startsWith("$") ? "" : version);
  }
  return all;
}

/**
 * The packages a change to a dependency manifest adds, with the version each asks for. Packages the manifest already
 * had are the user's or an earlier chunk's choice and never count. A manifest that can't be read adds nothing.
 */
export function addedRequirements(path: string, before: string | undefined, after: string): Requirement[] {
  const registry = manifestRegistry(path);
  if (registry === undefined) return [];
  const old = before === undefined ? new Map<string, string>() : manifestRequirements(path, before);
  const now = manifestRequirements(path, after);
  if (old === undefined || now === undefined) return [];
  return [...now].filter(([name]) => !old.has(name)).map(([name, spec]) => ({ registry, name, spec }));
}

/**
 * The major version a requirement's lower bound starts from (`^15.1.0`, `~15.1`, `>=15 <17`, `15.x`, `==4.2.*`,
 * `~> 7.1`, `>=4.2,<5` all give the first number), or undefined for one LarkCode doesn't judge: no version, a tag,
 * `*`, a URL, a path, `workspace:`, a union, or only an upper bound.
 */
export function lowerBoundMajor(spec: string): number | undefined {
  if (spec.includes("|") || spec.includes(" - ")) return undefined;
  const tokens = spec
    .replace(/(~>|~=|===|==|>=|<=|!=|\^|>|<|=|~)\s+/g, "$1")
    .split(/[,\s]+/)
    .filter((token) => token !== "");
  let major: number | undefined;
  for (const token of tokens) {
    if (token.startsWith("<") || token.startsWith("!=")) continue;
    const match = /^(?:\^|~>|~=|~|>=|>|===|==|=)?v?(\d+)(?:\.(?:\d+|x|X|\*))*(?:[-+][\w.]+|\.[A-Za-z][\w.]*)?$/.exec(
      token,
    );
    if (match?.[1] === undefined) return undefined;
    major ??= Number(match[1]);
  }
  return major;
}

/** Calendar versions (2024.1) aren't majors: a new year is no breaking change. */
const CALENDAR_VERSION_MAJOR = 1000;

/**
 * The packages a chunk adds at an older major version than their registry's current release (npm, PyPI, crates.io,
 * RubyGems, Packagist, Maven Central). Models write the versions they were trained on, which can be a major release or more behind, and an old
 * release's bugs (a build that crashes inside the framework, say) can't be fixed in the chunk's code at all.
 */
export async function outdatedAddedDependencies(
  changed: readonly { path: string; before: string | undefined; after: string }[],
  latestVersion: LatestVersionLookup,
): Promise<OutdatedDependency[]> {
  const added = changed
    .flatMap((file) =>
      addedRequirements(file.path, file.before, file.after).map((requirement) => ({
        ...requirement,
        manifest: file.path,
      })),
    )
    .filter((dep, i, all) => all.findIndex((o) => o.registry === dep.registry && o.name === dep.name) === i)
    .filter((dep) => lowerBoundMajor(dep.spec) !== undefined);
  const outdated: OutdatedDependency[] = [];
  for (let i = 0; i < added.length; i += LOOKUP_CONCURRENCY) {
    const batch = added.slice(i, i + LOOKUP_CONCURRENCY);
    const latest = await Promise.all(batch.map((dep) => latestVersion(dep.registry, dep.name)));
    batch.forEach((dep, j) => {
      const version = latest[j];
      const latestMajor = version === undefined ? undefined : Number(version.split(".")[0]);
      const major = lowerBoundMajor(dep.spec);
      if (
        version !== undefined &&
        latestMajor !== undefined &&
        major !== undefined &&
        latestMajor < CALENDAR_VERSION_MAJOR &&
        latestMajor > major
      ) {
        outdated.push({ ...dep, latest: version });
      }
    });
  }
  return outdated;
}

/** `next ^15.1.0 (newest 16.5.3), django >=4.2 (newest 6.0.1)`. */
export function outdatedList(outdated: readonly OutdatedDependency[]): string {
  return outdated.map((dep) => `${dep.name} ${dep.spec} (newest ${dep.latest})`).join(", ");
}

/** What the chunker is told when its chunk adds packages at old major versions. */
export function outdatedDependencyIssue(outdated: readonly OutdatedDependency[]): string {
  const manifests = [...new Set(outdated.map((dep) => dep.manifest))].join(", ");
  return (
    `This chunk adds packages at an older major version than their current release: ${outdatedList(outdated)}. ` +
    "A new dependency should start on its current release: an old one's bugs, such as a build that crashes inside " +
    `the package, can't be fixed in the chunk's code. Change these to the newest versions in ${manifests}, and ` +
    "update the code that uses them where their API changed, unless the spec asks for the older version or another " +
    "package needs it. Keep the rest of the chunk as it was."
  );
}
