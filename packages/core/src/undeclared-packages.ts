import { builtinModules } from "node:module";
import { posix } from "node:path";
import { z } from "zod";

/**
 * Finds packages a chunk's JavaScript or TypeScript newly imports that no `package.json` declares. The build is
 * supposed to catch them, but when the project's install already fails the build never runs, and a chunk that imports
 * `socket.io-client` without adding it went out unchecked. This check needs no install, so it always runs.
 */

/** Source files whose imports are checked. */
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;

/** `import x from "a"`, `import "a"`, `export * from "a"`, `import("a")`, `require("a")`. */
const IMPORT_PATTERNS: readonly RegExp[] = [
  /\b(?:import|export)\s[^'"`;]*?\sfrom\s*["']([^"'\n]+)["']/g,
  /\bimport\s*["']([^"'\n]+)["']/g,
  /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
];

/** Dependency fields of a `package.json` whose packages count as declared. */
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

const BUILTINS: ReadonlySet<string> = new Set(builtinModules);

/** One changed file of a chunk: its text before (undefined when new) and after. */
export interface ChangedScript {
  path: string;
  before: string | undefined;
  after: string;
}

/** A package a file imports that its `package.json` doesn't declare. */
export interface UndeclaredPackage {
  /** The importing file. */
  file: string;
  /** The package name, such as `socket.io-client` or `@scope/name`. */
  name: string;
  /** The `package.json` that should declare it. */
  manifest: string;
}

/**
 * The packages the chunk's changed scripts import that weren't imported there before and that the nearest
 * `package.json` above them doesn't list. Files with no `package.json` above them aren't checked (not a Node project,
 * or one LarkCode can't see the manifest of), and neither is a name that matches a top-level folder of the project
 * (a path alias such as `src/...`).
 * @param readManifest the text of a project file after the chunk, or undefined when it doesn't exist.
 * @param topLevel the names of the project's top-level files and folders.
 */
export async function undeclaredPackages(
  files: readonly ChangedScript[],
  readManifest: (path: string) => Promise<string | undefined>,
  topLevel: ReadonlySet<string>,
): Promise<UndeclaredPackage[]> {
  const found: UndeclaredPackage[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (!SCRIPT_FILE.test(file.path)) continue;
    const before = new Set(file.before === undefined ? [] : importedPackages(file.before));
    const added = importedPackages(file.after).filter((name) => !before.has(name) && !topLevel.has(name));
    if (added.length === 0) continue;
    const manifest = await nearestManifest(file.path, readManifest);
    if (manifest === undefined) continue;
    for (const name of added) {
      if (manifest.declared.has(name) || name === manifest.ownName || seen.has(`${manifest.path}:${name}`)) continue;
      seen.add(`${manifest.path}:${name}`);
      found.push({ file: file.path, name, manifest: manifest.path });
    }
  }
  return found;
}

/** What the chunker is told about undeclared packages, one line each. */
export function undeclaredPackageIssues(found: readonly UndeclaredPackage[]): string[] {
  return found.map(
    ({ file, name, manifest }) =>
      `${file} imports "${name}", but ${manifest} doesn't list it, so a fresh install can't find it. Add it to ` +
      `${manifest}'s dependencies (devDependencies for a test or build tool), or don't import it.`,
  );
}

/** The package names `text` imports, in order, without repeats: relative paths, builtins and URLs left out. */
export function importedPackages(text: string): string[] {
  const names = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const name = packageName(match[1] ?? "");
      if (name !== undefined) names.add(name);
    }
  }
  return [...names];
}

/** The package a specifier names (`@scope/name` or `name`), or undefined for a path, builtin, URL or alias. */
function packageName(specifier: string): string | undefined {
  if (specifier === "" || /^[./~#]/.test(specifier) || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) return undefined;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  if (specifier.startsWith("@") && (parts.length < 2 || parts[0] === "@")) return undefined;
  if (BUILTINS.has(name) || BUILTINS.has(specifier)) return undefined;
  return /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i.test(name) ? name : undefined;
}

/** The nearest `package.json` at or above `file`'s folder, with the packages it declares. */
async function nearestManifest(
  file: string,
  read: (path: string) => Promise<string | undefined>,
): Promise<{ path: string; declared: Set<string>; ownName: string | undefined } | undefined> {
  let dir = posix.dirname(file);
  for (;;) {
    const path = dir === "." ? "package.json" : `${dir}/package.json`;
    const text = await read(path);
    if (text !== undefined) {
      const parsed = parseManifest(text);
      // A manifest that isn't valid JSON is the install's to report, not this check's.
      return parsed && { path, ...parsed };
    }
    if (dir === ".") return undefined;
    dir = posix.dirname(dir);
  }
}

const ManifestSchema = z.looseObject({
  name: z.string().optional(),
  ...Object.fromEntries(DEPENDENCY_FIELDS.map((field) => [field, z.record(z.string(), z.unknown()).optional()])),
});

function parseManifest(text: string): { declared: Set<string>; ownName: string | undefined } | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = ManifestSchema.safeParse(json);
  if (!parsed.success) return undefined;
  const manifest: Record<string, unknown> = parsed.data;
  const declared = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const deps = manifest[field];
    if (typeof deps === "object" && deps !== null) for (const name of Object.keys(deps)) declared.add(name);
  }
  return { declared, ownName: parsed.data.name };
}
