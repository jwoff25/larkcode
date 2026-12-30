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
});
