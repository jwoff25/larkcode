import type { Command } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { CheckWorktree, rememberingRuns } from "./checks.js";
import { GitHelper } from "./git.js";
import { namedChecks } from "./named-checks.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const MANIFEST = JSON.stringify({ scripts: { test: "x", smoke: "x", "test:e2e": "x", dev: "x", deploy: "x" } });

describe("namedChecks", () => {
  const named = (verify: string, files: Record<string, string> = {}, known: Command[] = []) =>
    namedChecks(verify, async (path) => files[path], known).then((checks) => checks.map((check) => check.join(" ")));

  it("finds the check scripts a chunk names, once each, without those that run anyway", async () => {
    const verify = "Run npm test, `npm run smoke` and pnpm test:e2e. Then npm run smoke again.";
    const files = { "package.json": MANIFEST };
    expect(await named(verify, files, [["npm", "test"]])).toEqual(["npm run smoke", "pnpm run test:e2e"]);
  });

  it("never picks a script that starts or publishes something, or one the project doesn't have", async () => {
    const files = { "package.json": MANIFEST };
    expect(await named("npm run dev, npm run deploy, npm run lint", files)).toEqual([]);
    expect(await named("npm run smoke")).toEqual([]);
    expect(await named("npm run smoke", { "package.json": "{ not json" })).toEqual([]);
  });

  it("finds the tasks of a Makefile, a justfile and a composer.json", async () => {
    const files = {
      Makefile: "test := no\nCC := gcc\n.PHONY: lint\nlint check: main.o\n\t./lint\ndeploy:\n\t./deploy\n",
      justfile: 'smoke port="80": build\n  ./smoke\n',
      "composer.json": MANIFEST,
    };
    const verify = "Run make lint, make test, make deploy, just smoke and composer test.";
    expect(await named(verify, files)).toEqual(["composer run-script test", "make lint", "just smoke"]);
  });

  it("finds quoted commands of the language's own tools that only check", async () => {
    const verify =
      "Run `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check` and `cargo test walls`. Never " +
      "`cargo clippy --fix`, `cargo fmt`, `cargo run`, `go vet ./... && rm x` or a bare cargo check. Then `./gradlew lint`, " +
      "`./gradlew publish test`, `python -m mypy src`.";
    expect(await named(verify, {}, [["cargo", "test"]])).toEqual([
      "cargo clippy --all-targets -- -D warnings",
      "cargo fmt --check",
      "./gradlew lint",
      "python -m mypy src",
    ]);
  });
});

describe("a chunk whose check list names a script", () => {
  /** Checks a chunk that adds a smoke script running `code`. */
  async function checked(code: string, codeBefore?: string) {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const manifest = { path: "package.json", content: JSON.stringify({ scripts: { smoke: "node smoke.cjs" } }) };
    const headSha = git(root, "rev-parse", "HEAD");
    const baseSha =
      codeBefore === undefined
        ? headSha
        : await helper.commitFiles({
            base: headSha,
            files: [manifest, { path: "smoke.cjs", content: codeBefore }],
            message: "before",
          });
    const files = [manifest, { path: "smoke.cjs", content: code }];
    const sha = await helper.commitFiles({ base: baseSha, files, message: "x" });
    const worktree = new CheckWorktree(helper, {
      checks: { build: [process.execPath, "-e", "0"] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const notes: string[] = [];
    try {
      const outcome = await withActivity(
        (activity) => void (activity.isNote && notes.push(activity.message)),
        () => rememberingRuns(worktree, helper, baseSha, "Run npm run smoke.").run(sha, ["build"]),
      );
      return { outcome, notes };
    } finally {
      await worktree.dispose();
    }
  }

  it("fails its checks when the script fails", async () => {
    const { outcome } = await checked('console.error("no answer from /"); process.exit(1);');

    expect(outcome).toMatchObject({ ok: false, command: ["npm", "run", "smoke"] });
    expect(!outcome.ok && outcome.result.output).toContain("no answer from /");
  });

  it("passes with a note when the script can't run in the copy, such as when its port is taken", async () => {
    const { outcome, notes } = await checked('console.error("listen EADDRINUSE :::3000"); process.exit(1);');

    expect(outcome.ok).toBe(true);
    expect(notes[0]).toContain("`npm run smoke`");
  });

  it("doesn't blame the chunk for what the script reported before it, but does for anything new", async () => {
    const report = (...faults: string[]) =>
      `${faults.map((f) => `console.error("Error: ${f}");`).join(" ")} process.exit(1);`;
    expect((await checked(report("old fault"), report("old fault", "another"))).outcome.ok).toBe(true);
    expect((await checked(report("old fault", "new fault"), report("old fault"))).outcome.ok).toBe(false);
  });
});
