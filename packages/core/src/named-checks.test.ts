import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { CheckWorktree, rememberingRuns } from "./checks.js";
import { GitHelper } from "./git.js";
import { namedChecks } from "./named-checks.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const MANIFEST = JSON.stringify({ scripts: { test: "x", smoke: "x", "test:e2e": "x", dev: "x", deploy: "x" } });

describe("namedChecks", () => {
  it("finds the check scripts a chunk names, once each, without those that run anyway", () => {
    const verify = "Run npm test, `npm run smoke` and pnpm test:e2e. Then npm run smoke again.";

    expect(namedChecks(verify, MANIFEST, [["npm", "test"]])).toEqual([
      ["npm", "run", "smoke"],
      ["pnpm", "run", "test:e2e"],
    ]);
  });

  it("never picks a script that starts or publishes something, or one the project doesn't have", () => {
    expect(namedChecks("npm run dev, npm run deploy, npm run lint", MANIFEST, [])).toEqual([]);
    expect(namedChecks("npm run smoke", undefined, [])).toEqual([]);
    expect(namedChecks("npm run smoke", "{ not json", [])).toEqual([]);
  });
});

describe("a chunk whose check list names a script", () => {
  /** Checks a chunk that adds a smoke script running `code`. */
  async function checked(code: string) {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const baseSha = git(root, "rev-parse", "HEAD");
    const files = [
      { path: "package.json", content: JSON.stringify({ scripts: { smoke: "node smoke.cjs" } }) },
      { path: "smoke.cjs", content: code },
    ];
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
});
