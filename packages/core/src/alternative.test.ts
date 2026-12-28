import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { writeAlternative } from "./alternative.js";
import { CheckWorktree } from "./checks.js";
import { GitHelper } from "./git.js";
import { diagnosisReply, git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const chunk: PlanChunk = {
  id: "001",
  title: "Stand up the site",
  intent: "The site's skeleton.",
  files: ["src/a.mjs", "package.json"],
  estLines: 3,
  dependsOn: [],
  verify: "node src/a.mjs",
  status: "pending",
  attempts: [{ summary: "first try", reason: "too plain" }],
  boilerplate: false,
};

const alternative = (files: { path: string; content: string }[]) =>
  JSON.stringify({ approach: "Another way.", title: "Stand up the site", intent: "The site's skeleton.", files });

describe("writeAlternative", () => {
  it("asks once for current versions, then keeps the files a fix leaves out", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    // The build passes once the code says "fixed" and package.json is there.
    const build =
      "const fs = require('fs'); process.exit(fs.existsSync('package.json') && " +
      "fs.readFileSync('src/a.mjs', 'utf8').includes('fixed') ? 0 : 1)";
    const worktree = new CheckWorktree(gitHelper, {
      checks: { build: [process.execPath, "-e", build] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const old = { path: "package.json", content: '{ "dependencies": { "next": "^15.1.0" } }\n' };
    const current = { path: "package.json", content: '{ "dependencies": { "next": "^16.5.3" } }\n' };
    // 1: an old next; 2: the current one, but the build fails; 3: only the fixed code file.
    const chunker = scriptedProvider([
      alternative([{ path: "src/a.mjs", content: "export const a = 1;\n" }, old]),
      alternative([{ path: "src/a.mjs", content: "export const a = 2;\n" }, current]),
      diagnosisReply(),
      alternative([{ path: "src/a.mjs", content: "export const a = 'fixed';\n" }]),
    ]);
    try {
      const result = await writeAlternative({
        chunker: chunker.provider,
        git: gitHelper,
        worktree,
        baseSha: git(root, "rev-parse", "HEAD"),
        input: {
          spec: "# Spec",
          conventions: "# Conventions",
          chunk,
          rejected: [{ attempt: chunk.attempts[0] as PlanChunk["attempts"][number], patch: undefined }],
          files: [{ path: "src/a.mjs", current: undefined, planned: "a\n" }],
          laterChunks: [],
          budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
        },
        latestVersion: async (_registry, name) => (name === "next" ? "16.5.3" : undefined),
        onProgress: () => {},
      });

      expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("next ^15.1.0 (newest 16.5.3)");
      // Only the failed build is diagnosed before its fix; the version ask needs no diagnosis.
      expect(chunker.requests.map((r) => r.json?.name)).toEqual([
        "chunk_alternative",
        "chunk_alternative",
        "fix_diagnosis",
        "chunk_alternative",
      ]);
      expect(git(root, "show", `${result.appliedSha}:package.json`)).toContain("^16.5.3");
      expect(git(root, "show", `${result.appliedSha}:src/a.mjs`)).toContain("fixed");
    } finally {
      await worktree.dispose();
    }
  });

  it("sends back an alternative that breaks an existing test, applying the fix's edits to its last attempt", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const test =
      "if (require('fs').readFileSync('src/b.mjs', 'utf8').includes('broken')) throw new Error('b is broken')";
    const worktree = new CheckWorktree(gitHelper, {
      checks: { test: [process.execPath, "-e", test] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const baseSha = await gitHelper.commitFiles({
      base: git(root, "rev-parse", "HEAD"),
      files: [
        { path: "src/b.mjs", content: "export const b = 1;\n" },
        { path: "src/b.test.mjs", content: "// checks b\n" },
      ],
      message: "b",
    });
    const reply = (find: string, replace: string) =>
      JSON.stringify({
        approach: "Another way.",
        title: "Change b",
        intent: "b.",
        files: [{ path: "src/b.mjs", edits: [{ find, replace }] }],
      });
    const chunker = scriptedProvider([reply("b = 1", "b = 'broken'"), diagnosisReply(), reply("'broken'", "2")]);
    try {
      const result = await writeAlternative({
        chunker: chunker.provider,
        git: gitHelper,
        worktree,
        baseSha,
        input: {
          spec: "# Spec",
          conventions: "# Conventions",
          chunk,
          rejected: [],
          files: [],
          laterChunks: [],
          budget: { targetMin: 1, targetMax: 10, boilerplateMax: 15 },
        },
        onProgress: () => {},
      });

      expect(chunker.requests.at(-1)?.messages.at(-1)?.content).toContain("After this chunk the tests fail");
      expect(git(root, "show", `${result.appliedSha}:src/b.mjs`)).toBe("export const b = 2;");
    } finally {
      await worktree.dispose();
    }
  });
});
