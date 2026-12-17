import { posix } from "node:path";
import { ECOSYSTEMS, type Ecosystem } from "./dependency-ecosystems.js";

/**
 * Finds third-party packages a chunk's code newly imports that the project's dependency manifest doesn't declare, in
 * any language LarkCode knows the manifest of (see `ECOSYSTEMS`). The build is supposed to catch them, but when the
 * project's install already fails the build never runs: a chunk that imported `socket.io-client` without adding it
 * went out unchecked. This check needs no install, so it always runs. It only flags what it is sure of: a file with
 * no manifest above it, or a manifest it can't read, isn't checked.
 */

/** One changed file of a chunk: its text before (undefined when new) and after. */
export interface ChangedScript {
  path: string;
  before: string | undefined;
  after: string;
}

/** A package a file imports that its manifest doesn't declare. */
export interface UndeclaredPackage {
  /** The importing file. */
  file: string;
  /** The package as the code names it, such as `socket.io-client`, `yaml` or `github.com/gorilla/mux`. */
  name: string;
  /** The manifest that should declare it. */
  manifest: string;
  /** Where in the manifest it goes, such as "dependencies (devDependencies for a test or build tool)". */
  where: string;
}

/**
 * The packages the chunk's changed files import that weren't imported there before and that the nearest manifest of
 * their language doesn't declare. A name that matches any file or folder of the project (a local module such as
 * `src/mypkg` imported as `mypkg`, or a path alias) is taken as local and left alone.
 * @param read the text of a project file after the chunk, or undefined when it doesn't exist.
 * @param projectPaths every file of the project after the chunk.
 */
export async function undeclaredPackages(
  files: readonly ChangedScript[],
  read: (path: string) => Promise<string | undefined>,
  projectPaths: readonly string[],
): Promise<UndeclaredPackage[]> {
  const projectNames = localNamesOf(projectPaths);
  const found: UndeclaredPackage[] = [];
  const reported = new Set<string>();
  for (const file of files) {
    const ecosystem = ECOSYSTEMS.find((e) => e.sourceFile.test(file.path));
    if (ecosystem === undefined) continue;
    const before = new Set(file.before === undefined ? [] : ecosystem.imports(file.before));
    const local = ecosystem.localNames?.(file.after) ?? new Set<string>();
    const added = ecosystem
      .imports(file.after)
      .filter((name) => !before.has(name) && !local.has(name) && !projectNames.has(name.split("/")[0] ?? name));
    if (added.length === 0) continue;
    const manifest = await nearestManifest(ecosystem, file.path, read);
    if (manifest === undefined) continue;
    for (const name of added) {
      const key = `${manifest.path}\0${name}`;
      if (manifest.declares(name) || reported.has(key)) continue;
      reported.add(key);
      found.push({ file: file.path, name, manifest: manifest.path, where: ecosystem.where });
    }
  }
  return found;
}

/** What the chunker is told about undeclared packages, one line each. */
export function undeclaredPackageIssues(found: readonly UndeclaredPackage[]): string[] {
  return found.map(
    ({ file, name, manifest, where }) =>
      `${file} imports "${name}", but ${manifest} doesn't declare it, so a fresh install can't find it. Add it to ` +
      `${manifest} under ${where}, or don't import it.`,
  );
}

/** Every folder name and file name (with and without its extension) in `paths`. */
function localNamesOf(paths: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const path of paths) {
    for (const part of path.split("/")) {
      names.add(part);
      names.add(part.replace(/\.[^.]+$/, ""));
    }
  }
  return names;
}

/**
 * The nearest folder at or above `file`'s with a manifest of `ecosystem`, and whether that folder's manifests declare
 * a name. Every manifest of the ecosystem in that folder counts (`requirements.txt` beside `requirements-dev.txt`).
 */
async function nearestManifest(
  ecosystem: Ecosystem,
  file: string,
  read: (path: string) => Promise<string | undefined>,
): Promise<{ path: string; declares: (name: string) => boolean } | undefined> {
  let dir = posix.dirname(file);
  for (;;) {
    const texts: { path: string; text: string }[] = [];
    for (const name of ecosystem.manifests) {
      const path = dir === "." ? name : `${dir}/${name}`;
      const text = await read(path);
      if (text !== undefined) texts.push({ path, text });
    }
    const first = texts[0];
    if (first !== undefined) {
      const parsed = texts.map(({ text }) => ecosystem.declared(text));
      // A manifest it can't read (invalid, or one that runs code such as setup.py) is the install's to report.
      if (parsed.some((declared) => declared === undefined)) return undefined;
      return { path: first.path, declares: (name) => parsed.some((declared) => declared?.(name) === true) };
    }
    if (dir === ".") return undefined;
    dir = posix.dirname(dir);
  }
}
