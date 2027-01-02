// Works out which tests matter for a change, for `pnpm test:changed`. Everything here is pure: the files come in as a
// map from repository path to text.

/** How many imports may lie between a test and a changed file. Nearly every test reaches nearly every file in the end. */
export const MAX_DISTANCE = 2;

const CODE_FILE = /\.(?:ts|tsx|mjs|js)$/;
const TEST_FILE = /\.test\.(?:ts|tsx|mjs)$/;
/** Helpers many tests share. They reach most of the code, so they only count as a link when they changed themselves. */
const TEST_HELPER = /(?:^|\/)(?:test-[^/]+|testing)\.(?:ts|tsx|mjs)$/;
/** Changes that can affect any test of every package: dependencies and the shared settings. */
const GLOBAL_FILE = /^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|package\.json|tsconfig\.base\.json|turbo\.json)$/;
/** Changes that can affect any test of their own package. */
const PACKAGE_FILE = /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vitest\.config\.ts|test-setup\.ts)$/;
/** The test that every text the packages show has a translation; any of their code can add a text. */
const TRANSLATION_TEST = "packages/i18n/src/ja.test.ts";
/** Folders too common for a mention of one to mean that its files are read. */
const COMMON_FOLDERS = new Set(["src", "docs", "packages"]);

/** An import or re-export: whether it is type-only, its clause, and where it points. */
const IMPORTS = /(?:^|\n)\s*(?:import|export)\s+(type\s+)?((?:[^"';]*?)\s*from\s+)?["']([^"']+)["']/g;
const DYNAMIC_IMPORTS = /\bimport\(\s*["'](\.[^"']+)["']\s*\)/g;
const EXPORTED =
  /(?:^|\n)export\s+(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const|let|enum)\s+([A-Za-z_$][\w$]*)/g;

/** Whether `path` is a test file. */
export function isTest(path) {
  return TEST_FILE.test(path);
}

/** The folder of the package `path` is in, such as `packages/core`, or undefined outside every package. */
export function packageOf(path) {
  return /^(?:packages\/[^/]+|site|scripts)(?=\/)/.exec(path)?.[0];
}

/** The file a relative import in `from` names, or undefined when there is none. */
function resolveImport(from, specifier, files) {
  const parts = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  const path = parts.join("/");
  const stem = path.replace(/\.js$/, "");
  return [path, `${stem}.ts`, `${stem}.tsx`, `${stem}.mjs`].find((candidate) => files.has(candidate));
}

/** The names an import clause such as `{ a, type B, c as d }` asks for, or "all" for `* as x` and bare imports. */
function importedNames(clause) {
  const list = /\{([^}]*)\}/.exec(clause ?? "");
  if (!list) return "all";
  return list[1]
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "" && !name.startsWith("type "))
    .map((name) => name.split(/\s+as\s+/)[0]);
}

/**
 * Who imports each file: a map from a file to the files that import it. An import from another package
 * (`@larkcode/core`) counts for the files that export the names it asks for. Type-only imports don't count: they
 * can't change what a test does, and the type check covers them.
 */
export function importersOf(files) {
  const exportersByName = new Map();
  for (const [path, text] of files) {
    if (!CODE_FILE.test(path) || isTest(path)) continue;
    for (const [, name] of text.matchAll(EXPORTED)) {
      const key = `${packageOf(path)}:${name}`;
      exportersByName.set(key, [...(exportersByName.get(key) ?? []), path]);
    }
  }
  const importers = new Map();
  const link = (imported, importer) => {
    if (!importers.has(imported)) importers.set(imported, new Set());
    importers.get(imported).add(importer);
  };
  for (const [path, text] of files) {
    if (!CODE_FILE.test(path)) continue;
    // `delivery.test.ts` is the test of `delivery.ts`, even when it only reaches it through a shared helper.
    const tested = isTest(path) && resolveImport(path, `./${path.split("/").at(-1).split(".test.")[0]}.js`, files);
    if (tested) link(tested, path);
    for (const [, typeOnly, clause, specifier] of text.matchAll(IMPORTS)) {
      if (typeOnly) continue;
      const names = importedNames(clause);
      if (specifier.startsWith(".")) {
        const target = resolveImport(path, specifier, files);
        if (target !== undefined && names.length > 0) link(target, path);
        continue;
      }
      const other = /^@larkcode\/([^/]+)/.exec(specifier)?.[1];
      if (other === undefined || names === "all") continue;
      for (const name of names) {
        for (const exporter of exportersByName.get(`packages/${other}:${name}`) ?? []) link(exporter, path);
      }
    }
    for (const [, specifier] of text.matchAll(DYNAMIC_IMPORTS)) {
      const target = resolveImport(path, specifier, files);
      if (target !== undefined) link(target, path);
    }
  }
  return importers;
}

/**
 * The files that read `path`, a file that isn't code, going by its name or, for those that list a whole folder, the
 * quoted name of its folder.
 */
function readersOf(path, files) {
  const [name, folder] = path.split("/").reverse();
  const isRead = (text) =>
    text.includes(name) || (folder !== undefined && !COMMON_FOLDERS.has(folder) && text.includes(`"${folder}"`));
  return [...files].filter(([, text]) => isRead(text)).map(([file]) => file);
}

/**
 * The tests to run for `changed` (repository paths, deleted files included), sorted: changed tests, tests within
 * `MAX_DISTANCE` imports of a changed file, and tests that name a changed file. A file that isn't code, such as a
 * stylesheet or a workflow, counts as imported by the files that read it (see `readersOf`). `files` holds the text of every source file.
 */
export function testsFor(changed, files) {
  const tests = [...files.keys()].filter(isTest);
  const selected = new Set();
  const addAll = (paths) => {
    for (const path of paths) selected.add(path);
  };
  const importers = importersOf(files);
  for (const path of changed) {
    if (GLOBAL_FILE.test(path)) return tests.sort();
    if (PACKAGE_FILE.test(path)) addAll(tests.filter((test) => packageOf(test) === packageOf(path)));
    if (isTest(path)) {
      if (files.has(path)) selected.add(path);
      continue;
    }
    if (path.startsWith("packages/") && CODE_FILE.test(path) && files.has(TRANSLATION_TEST))
      selected.add(TRANSLATION_TEST);
    let reached = new Set([path]);
    for (let distance = 1; distance <= MAX_DISTANCE; distance += 1) {
      const next = new Set();
      for (const file of reached) {
        if (file !== path && TEST_HELPER.test(file)) continue;
        const isData = file === path && !CODE_FILE.test(path);
        for (const importer of isData ? readersOf(path, files) : (importers.get(file) ?? [])) next.add(importer);
      }
      addAll([...next].filter(isTest));
      reached = next;
    }
    const name = path.split("/").at(-1) ?? path;
    addAll(tests.filter((test) => files.get(test)?.includes(name)));
  }
  return [...selected].sort();
}
