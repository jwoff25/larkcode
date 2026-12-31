import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Command } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { CheckWorktree, scrubEnv } from "./checks.js";
import { GitHelper } from "./git.js";
import { singleTestCommand, singleTestRunner } from "./single-test.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("singleTestCommand", () => {
  it.each<[string, string]>([
    ["node --test", "node --test t/a.x"],
    ["node --import tsx --test --test-reporter=dot test/", "node --import tsx --test --test-reporter=dot t/a.x"],
    ["npx vitest run", "npx vitest run t/a.x"],
    ["pnpm exec jest --ci", "pnpm exec jest t/a.x"],
    ["python3 -m unittest discover -s test -t .", "python3 -m unittest t/a.x"],
    ["python -m pytest -q", "python -m pytest t/a.x"],
    ["go test ./...", "go test ./t"],
    ["uv run pytest -q", "uv run pytest t/a.x"],
    ["npx mocha --exit", "npx mocha t/a.x"],
    ["php vendor/bin/phpunit --colors", "php vendor/bin/phpunit t/a.x"],
    ["mix test", "mix test t/a.x"],
    ["bun test", "bun test t/a.x"],
    ["deno test --allow-read", "deno test --allow-read t/a.x"],
    ["dotnet test App.sln --no-restore", "dotnet test App.sln --filter FullyQualifiedName~a"],
    ["swift test", "swift test --filter a"],
  ])("narrows %s", (command, narrowed) => {
    expect(singleTestCommand(command.split(" "))?.("t/a.x")).toEqual(narrowed.split(" "));
  });

  it("reads what a package.json script runs", () => {
    const narrow = (command: Command, test: string) => singleTestCommand(command, { test, "test:unit": test })?.("a.x");
    expect(narrow(["npm", "test"], "vitest run --coverage")).toEqual(["npx", "--no-install", "vitest", "run", "a.x"]);
    expect(narrow(["pnpm", "run", "test:unit"], "node --test")).toEqual(["node", "--test", "a.x"]);
    expect(narrow(["npm", "test"], "tsc && node --test dist")).toBeUndefined();
    expect(singleTestCommand(["npm", "test"])).toBeUndefined();
  });

  it.each<[string, string]>([
    ["tests/walls.rs", "--test walls"],
    ["tests/walls/main.rs", "--test walls"],
    ["crates/engine/tests/walls.rs", "--manifest-path crates/engine/Cargo.toml --test walls"],
    ["src/collision.rs", "collision::"],
    ["crates/engine/src/map/tiles.rs", "--manifest-path crates/engine/Cargo.toml map::tiles::"],
    ["src/map/mod.rs", "map::"],
    ["src/lib.rs", ""],
  ])("runs the Rust tests of %s", (path, target) => {
    const narrow = singleTestCommand(["cargo", "test", "--workspace", "--release"]);
    expect(narrow?.(path).join(" ")).toBe(`cargo test --release ${target}`.trim());
  });

  it("runs the tests of a Java or Kotlin class with Gradle and Maven", () => {
    const narrow = (command: string, path: string) => singleTestCommand(command.split(" "))?.(path).join(" ");
    const test = "app/src/test/java/shop/PriceTest.java";
    expect(narrow("./gradlew test", test)).toBe("./gradlew :app:test --tests *PriceTest");
    expect(narrow("gradle test", "src/test/kotlin/PriceTest.kt")).toBe("gradle test --tests *PriceTest");
    expect(narrow("mvn -B verify", test)).toBe("mvn -q -Dtest=PriceTest -Dsurefire.failIfNoSpecifiedTests=false test");
  });

  it("leaves a program it doesn't know alone", () => {
    expect(singleTestCommand(["make", "test"])).toBeUndefined();
  });
});

describe("singleTestRunner", () => {
  it("runs a throwaway test on a commit and tells a failure from a test that can't run", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await writeFile(join(root, "sum.mjs"), "export const sum = (a, b) => a - b;\n");
    git(root, "add", ".");
    git(root, "commit", "--quiet", "-m", "Start");
    const sha = git(root, "rev-parse", "HEAD");
    const helper = new GitHelper(root);
    const trials: (number | null)[] = [];
    const worktree = new CheckWorktree(helper, {
      checks: { test: ["node", "--test"] },
      env: scrubEnv(process.env),
      onTrial: async (_trial, { exitCode }) => void trials.push(exitCode),
    });
    try {
      const run = await singleTestRunner(helper, worktree, sha);
      const tryOut = (code: string) => run?.(sha, { path: "try.test.mjs", content: code });
      const start = 'import assert from "node:assert";\nimport { sum } from "./sum.mjs";\n';
      expect(await tryOut(`${start}assert.equal(sum(3, 1), 2);`)).toMatchObject({ result: "passes" });
      expect(await tryOut(`${start}assert.equal(sum(1, 2), 3);`)).toMatchObject({
        result: "fails",
        output: expect.stringContaining("-1"),
      });
      expect(await tryOut('import "./nothing.mjs";')).toMatchObject({ result: "broken" });
      expect(await helper.tryShowFile(sha, "try.test.mjs")).toBeUndefined();
      expect(trials).toEqual([0, 1, 1]);
    } finally {
      await worktree.dispose();
    }
  });

  it.each<[string, string, number]>([
    ["passes", "running 0 tests\n\nrunning 2 tests\ntest result: ok.\n", 0],
    ["broken", "running 0 tests\n\ntest result: ok. 0 passed\n", 0],
    ["broken", "error[E0425]: cannot find function `walk`\n", 101],
    ["fails", "running 1 test\nthread 'slides' panicked at tests/walls.rs:4:5\n", 101],
    ["broken", "No test matches the given testcase filter `FullyQualifiedName~a` in Shop.dll", 0],
    ["passes", "No test matches the given testcase filter in A.dll\nPassed!  - Failed: 0, Passed: 2\n", 0],
  ])("reads %s from what a runner prints", async (result, output, exitCode) => {
    const worktree = {
      commandFor: (): Command => ["cargo", "test"],
      runCommandAt: async () => ({ exitCode, output, timedOut: false }),
    };
    const run = await singleTestRunner({ tryShowFile: async () => undefined } as never, worktree, "base");
    expect(await run?.("sha", { path: "tests/walls.rs" })).toMatchObject({ result });
  });

  it("tells a test that was stopped before it ended from one that failed", async () => {
    const worktree = {
      commandFor: (): Command => ["vitest", "run"],
      runCommandAt: async () => ({ exitCode: null, output: "RUN  v5.1.2\nReferenceError: x", timedOut: true }),
    };
    const run = await singleTestRunner({ tryShowFile: async () => undefined } as never, worktree, "base");
    expect(await run?.("sha", { path: "a.test.ts" })).toMatchObject({ result: "timed-out" });
  });
});
