// Runs only the tests that matter for your changes: `pnpm test:changed`. See changed-tests-lib.mjs for how they are
// chosen. `pnpm test` still runs everything.
//
//   pnpm test:changed                 changes since this branch left origin/main, committed or not
//   pnpm test:changed --since <ref>   changes since another commit or branch
//   pnpm test:changed --list          only name the tests
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isTest, packageOf, testsFor } from "./changed-tests-lib.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const paths = (listing) => listing.split("\0").filter((path) => path !== "");

/** Runs pnpm with the user's terminal, and returns its exit code. */
function pnpm(args, cwd = root) {
  // Windows only starts pnpm, a .cmd file, through a shell. The arguments are paths in this repository, with no spaces.
  const result = spawnSync("pnpm", args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

const { values } = parseArgs({
  options: { since: { type: "string", default: "origin/main" }, list: { type: "boolean", default: false } },
});

const base = git("merge-base", values.since, "HEAD").trim();
const changed = [
  ...paths(git("diff", "--name-only", "--no-renames", "-z", base)),
  ...paths(git("ls-files", "--others", "--exclude-standard", "-z")),
];
const sources = paths(git("ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "-z")).filter(
  (path) => packageOf(path) !== undefined && /\.(?:ts|tsx|mjs|js)$/.test(path) && existsSync(join(root, path)),
);
const files = new Map(sources.map((path) => [path, readFileSync(join(root, path), "utf8")]));
const tests = testsFor(changed, files);

const total = sources.filter(isTest).length;
console.log(`${changed.length} changed files since ${values.since}: ${tests.length} of ${total} test files matter.`);
for (const test of tests) console.log(`  ${test}`);
if (values.list || tests.length === 0) process.exit(0);

// Packages use each other's built files, so build first; turbo skips what hasn't changed. No test needs the desktop
// app's own build.
if (pnpm(["exec", "turbo", "run", "build", "--filter=!@larkcode/desktop", "--output-logs=errors-only"]) !== 0) {
  process.exit(1);
}

// One package at a time: each run already uses every core, and side by side they slow each other past the time limits.
const byPackage = Map.groupBy(tests, (test) => packageOf(test));
const failed = [];
for (const [folder, inPackage] of byPackage) {
  console.log(`\n${folder}`);
  const relative = inPackage.map((test) => test.slice(folder.length + 1));
  if (pnpm(["exec", "vitest", "run", ...relative], join(root, folder)) !== 0) failed.push(folder);
}
if (failed.length > 0) {
  console.error(`\nTests failed in ${failed.join(", ")}.`);
  process.exit(1);
}
