/**
 * Folders that package managers, build tools and caches fill, in any language: installed packages (node_modules,
 * virtual environments, CocoaPods), build output (Rust's target, Gradle's build, .NET's bin and obj) and caches. They
 * hold thousands of files nobody wrote, so they never go into a checkpoint, a review or a prompt, even in a project
 * whose `.gitignore` doesn't list them. Only untracked folders count: one the user has committed (such as a Go vendor
 * folder) is theirs, and LarkCode treats it like any other.
 */

/** Folder names that are always tool output, wherever they are. */
const ALWAYS_NAMES: ReadonlySet<string> = new Set([
  // JavaScript and TypeScript
  "node_modules",
  "bower_components",
  "jspm_packages",
  ".pnpm-store",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".parcel-cache",
  ".angular",
  ".expo",
  ".vercel",
  ".netlify",
  ".serverless",
  ".cache",
  // Python
  ".venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nox",
  ".eggs",
  ".ipynb_checkpoints",
  // JVM, Android and Kotlin
  ".gradle",
  ".kotlin",
  // Apple platforms
  "Pods",
  "DerivedData",
  ".build",
  // Dart and Flutter
  ".dart_tool",
  ".pub-cache",
  // Haskell, Elixir, OCaml, Zig, Terraform
  ".stack-work",
  "dist-newstyle",
  "_build",
  ".elixir_ls",
  ".zig-cache",
  "zig-cache",
  "zig-out",
  ".terraform",
  // C and C++ (CMake)
  "CMakeFiles",
  // Environment managers
  ".direnv",
]);

/** Folder-name endings and beginnings that are always tool output. */
const ALWAYS_SUFFIXES: readonly string[] = [".egg-info"];
const ALWAYS_PREFIXES: readonly string[] = ["cmake-build-"];

/**
 * Files that mark the folder holding them as tool output: a Python virtual environment of any name, and the standard
 * cache-directory tag that Cargo, among others, writes.
 */
const MARKER_FILES: readonly string[] = ["pyvenv.cfg", "CACHEDIR.TAG"];

/**
 * Common names that are tool output only beside the manifest of the tool that makes them; elsewhere (a `build/`
 * folder of icons, a `bin/` folder of scripts) they are the user's own.
 */
const BY_MANIFEST: Readonly<Record<string, (siblings: readonly string[]) => boolean>> = {
  target: hasAny("Cargo.toml", "pom.xml", "build.sbt"),
  build: hasAny(
    "build.gradle",
    "build.gradle.kts",
    "settings.gradle",
    "settings.gradle.kts",
    "pubspec.yaml",
    "CMakeLists.txt",
    "setup.py",
    "pyproject.toml",
  ),
  dist: hasAny("package.json", "pyproject.toml", "setup.py"),
  out: hasAny("build.gradle", "build.gradle.kts", "package.json"),
  vendor: hasAny("composer.json", "Gemfile", "go.mod"),
  deps: hasAny("mix.exs"),
  bin: isDotnetProject,
  obj: isDotnetProject,
};

/** Lists the names in a folder of the project (relative, POSIX; "" is the root), or [] when it can't be read. */
export type FolderReader = (folder: string) => Promise<readonly string[]>;

/**
 * The top-most dependency, build and cache folders among `untrackedPaths` (git's untracked, not ignored files,
 * relative and POSIX), sorted. A folder inside one already found is never listed separately.
 * @param readFolder lists a folder's names, to find a manifest beside a folder such as `target`.
 */
export async function dependencyFolders(
  untrackedPaths: readonly string[],
  readFolder: FolderReader,
): Promise<string[]> {
  const untracked = new Set(untrackedPaths);
  const verdicts = new Map<string, Promise<boolean>>();
  const found = new Set<string>();
  const isDependencyFolder = (folder: string): Promise<boolean> => {
    let verdict = verdicts.get(folder);
    if (!verdict) {
      verdict = judge(folder, untracked, readFolder);
      verdicts.set(folder, verdict);
    }
    return verdict;
  };
  for (const path of untrackedPaths) {
    const parts = path.split("/");
    // Every folder on the path, from the top; the file itself (the last part) is not a folder.
    for (let depth = 1; depth < parts.length; depth++) {
      const folder = parts.slice(0, depth).join("/");
      if (found.has(folder)) break;
      if (await isDependencyFolder(folder)) {
        found.add(folder);
        break;
      }
    }
  }
  return [...found].sort();
}

async function judge(folder: string, untracked: ReadonlySet<string>, readFolder: FolderReader): Promise<boolean> {
  const name = folder.slice(folder.lastIndexOf("/") + 1);
  if (ALWAYS_NAMES.has(name)) return true;
  if (ALWAYS_SUFFIXES.some((suffix) => name.endsWith(suffix))) return true;
  if (ALWAYS_PREFIXES.some((prefix) => name.startsWith(prefix))) return true;
  if (MARKER_FILES.some((marker) => untracked.has(`${folder}/${marker}`))) return true;
  const byManifest = BY_MANIFEST[name];
  if (!byManifest) return false;
  const parent = folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "";
  return byManifest(await readFolder(parent));
}

function hasAny(...manifests: string[]): (siblings: readonly string[]) => boolean {
  return (siblings) => manifests.some((manifest) => siblings.includes(manifest));
}

function isDotnetProject(siblings: readonly string[]): boolean {
  return siblings.some((name) => /\.(csproj|fsproj|vbproj|sln)$/i.test(name));
}

/** Whether `path` (relative, POSIX) is one of `folders` or inside one. */
export function isInFolders(path: string, folders: readonly string[]): boolean {
  return folders.some((folder) => path === folder || path.startsWith(`${folder}/`));
}
