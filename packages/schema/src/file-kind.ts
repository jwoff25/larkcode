/**
 * What a project file is for, judged from its path alone so it works for any language: `test` for tests, `config`
 * for build files, configuration, resources, assets and docs, `code` for everything else (the program itself). The
 * UI colours file tabs by kind, and the line budget doesn't count test lines.
 */
export type FileKind = "code" | "test" | "config";

/** Folders whose files are tests, at any depth (`src/test/java/...` in Maven and Gradle layouts too). */
const TEST_FOLDERS = new Set(["test", "tests", "__tests__", "__test__", "spec", "specs", "e2e"]);

/**
 * File names that mark a test: `x.test.ts`, `x.spec.js`, `x_test.go`, `test_x.py`, `XTest.java`, `x_spec.rb`,
 * and a single `test.js`, `tests.py` or `tests.rs`.
 */
const TEST_NAME_PATTERN =
  /(?:\.(?:test|spec|e2e)\.[^./]+$|_(?:tests?|spec)\.[^./]+$|^test_[^/]+\.py$|^tests?\.(?:[cm]?[jt]s|py|rs)$|(?:Tests?|Spec|IT)\.(?:java|kt|kts|scala|groovy|cs|fs|swift|m|php)$)/;

/** Folders of resources and assets: whatever is in them is not code. */
const RESOURCE_FOLDERS = new Set(["resources", "assets", "static", "public", "images", "img", "fonts", "media"]);

/** Build, dependency and tool files, by exact name. */
const CONFIG_NAMES = new Set([
  "Makefile",
  "makefile",
  "GNUmakefile",
  "Dockerfile",
  "Containerfile",
  "Procfile",
  "Rakefile",
  "Gemfile",
  "Gemfile.lock",
  "Pipfile",
  "Pipfile.lock",
  "CMakeLists.txt",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "gradlew",
  "gradlew.bat",
  "mvnw",
  "mvnw.cmd",
  "go.mod",
  "go.sum",
  "Cargo.lock",
  "setup.py",
  "Package.swift",
  "LICENSE",
  "CODEOWNERS",
]);

/** Extensions of data, configuration, documentation and asset files. */
const CONFIG_EXTENSIONS = new Set([
  // Data and configuration
  "json",
  "jsonc",
  "json5",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "properties",
  "xml",
  "plist",
  "env",
  "lock",
  "lockb",
  "csproj",
  "fsproj",
  "sln",
  "gradle",
  "editorconfig",
  // Documentation
  "md",
  "mdx",
  "markdown",
  "txt",
  "rst",
  "adoc",
  // Images, fonts, audio and video
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "ico",
  "icns",
  "svg",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "mp3",
  "wav",
  "ogg",
  "mp4",
  "webm",
  "pdf",
]);

/** Tool config files written as code, such as `vite.config.ts`, `jest.config.js` or `.eslintrc.cjs`. */
const CODE_CONFIG_PATTERN = /(?:\.config\.[cm]?[jt]s$|^\.[^/]*rc(?:\.[cm]?[jt]s)?$)/;

/** What `path` (a project path with `/` separators) is for. Tests win over config: `tests/fixtures/a.json` is a test. */
export function fileKind(path: string): FileKind {
  const parts = path.split("/");
  const name = parts.at(-1) ?? path;
  const folders = parts.slice(0, -1).map((folder) => folder.toLowerCase());
  if (TEST_NAME_PATTERN.test(name) || folders.some((folder) => TEST_FOLDERS.has(folder))) return "test";
  if (isConfigName(name) || folders.some((folder) => RESOURCE_FOLDERS.has(folder) || folder.startsWith("."))) {
    return "config";
  }
  return "code";
}

/** Whether `path` is a test file (see `fileKind`). */
export function isTestFile(path: string): boolean {
  return fileKind(path) === "test";
}

function isConfigName(name: string): boolean {
  if (CONFIG_NAMES.has(name) || CODE_CONFIG_PATTERN.test(name)) return true;
  // Dotfiles such as .gitignore, .env.example and .nvmrc are tool settings.
  if (name.startsWith(".")) return true;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  return CONFIG_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}
