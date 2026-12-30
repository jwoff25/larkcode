import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CheckWorktree } from "./checks.js";
import { chunkPathRule } from "./chunk-code.js";
import { unapplyChunk } from "./chunk-files.js";
import { GitHelper } from "./git.js";
import { withInstallStep, withLockfiles } from "./lockfiles.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const LOCKFILE = "package-lock.json";

/** Stands in for `npm install`: the lockfile holds what package.json says. */
const INSTALL =
  "const fs = require('fs'); fs.writeFileSync('package-lock.json', 'locked ' + fs.readFileSync('package.json', 'utf8'))";

/** A project with a manifest and its lockfile, and `chunk` committed on it. */
async function projectWith(chunk: { path: string; content: string }[], install = INSTALL) {
  const root = await makeRepoWithCommit(await tempDir());
  const helper = new GitHelper(root);
  const baseSha = await helper.commitFiles({
    base: git(root, "rev-parse", "HEAD"),
    files: [
      { path: "package.json", content: "one\n" },
      { path: LOCKFILE, content: "locked one\n" },
    ],
    message: "before",
  });
  const sha = await helper.commitFiles({ base: baseSha, files: chunk, message: "the chunk" });
  const worktree = new CheckWorktree(helper, {
    checks: { setup: [process.execPath, "-e", install] },
    env: { PATH: process.env.PATH ?? "" },
  });
  return { root, helper, baseSha, sha, worktree };
}

describe("a chunk's lockfiles", () => {
  it("follow the manifest the chunk changes, in the same commit", async () => {
    const { root, helper, baseSha, sha, worktree } = await projectWith([
      { path: "package.json", content: "two\n" },
      { path: "a.mjs", content: "1\n" },
    ]);
    try {
      const locked = await withLockfiles(helper, worktree, { baseSha, sha });

      expect(await helper.changedFiles(baseSha, locked, ["."])).toEqual(["a.mjs", LOCKFILE, "package.json"]);
      expect(git(root, "show", `${locked}:${LOCKFILE}`)).toBe("locked two");
      expect(git(root, "rev-parse", `${locked}^`)).toBe(baseSha);
    } finally {
      await worktree.dispose();
    }
  });

  it("are added when a new project gets its first packages, but not those of the packages themselves", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const baseSha = git(root, "rev-parse", "HEAD");
    const files = [{ path: "package.json", content: "one\n" }];
    const sha = await helper.commitFiles({ base: baseSha, files, message: "the chunk" });
    const install = `${INSTALL}; fs.mkdirSync('node_modules/a', { recursive: true }); fs.writeFileSync('node_modules/a/yarn.lock', '')`;
    const worktree = new CheckWorktree(helper, {
      checks: { setup: [process.execPath, "-e", install] },
      env: { PATH: process.env.PATH ?? "" },
    });
    try {
      const locked = await withLockfiles(helper, worktree, { baseSha, sha });
      expect(await helper.changedFiles(baseSha, locked, ["."])).toEqual([LOCKFILE, "package.json"]);
    } finally {
      await worktree.dispose();
    }
  });

  it.runIf(process.platform !== "win32")(
    "follow the manifest when the project installs with `npm ci`, which refuses to touch them",
    async () => {
      const { helper, baseSha, sha, worktree } = await projectWith([{ path: "package.json", content: "two\n" }]);
      // Stands in for npm: `ci` fails, `install` writes the lockfile.
      const bin = await tempDir();
      const script = `#!${process.execPath}\nif (process.argv[2] === "ci") process.exit(1);\n${INSTALL}\n`;
      await writeFile(join(bin, "npm"), script, { mode: 0o755 });
      const frozen = new CheckWorktree(helper, {
        checks: { setup: ["npm", "ci"] },
        env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
      });
      try {
        const locked = await withLockfiles(helper, frozen, { baseSha, sha });
        expect(await helper.tryShowFile(locked, LOCKFILE)).toBe("locked two\n");
      } finally {
        await frozen.dispose();
        await worktree.dispose();
      }
    },
  );

  it.each([
    ["the chunk changes no manifest", [{ path: "a.mjs", content: "1\n" }], INSTALL],
    ["the install leaves them alone", [{ path: "package.json", content: "two\n" }], "0"],
    ["the install fails", [{ path: "package.json", content: "two\n" }], `${INSTALL}; process.exit(1)`],
  ])("stay as they are when %s", async (_when, chunk, install) => {
    const { helper, baseSha, sha, worktree } = await projectWith(chunk, install);
    try {
      expect(await withLockfiles(helper, worktree, { baseSha, sha })).toBe(sha);
    } finally {
      await worktree.dispose();
    }
  });

  it("don't stop the chunk being taken back after a tool rewrote them", async () => {
    const { root, helper, baseSha, sha } = await projectWith([{ path: LOCKFILE, content: "locked two\n" }]);
    await writeFile(join(root, LOCKFILE), "locked two, by another npm\n");

    const taken = unapplyChunk(
      root,
      helper,
      { id: "001", baseSha, appliedSha: sha, changes: [{ file: LOCKFILE }] },
      "refuse",
      "fix",
    );

    await expect(taken).resolves.toEqual([LOCKFILE]);
  });

  it("are never written by the model, even when the plan lists one", () => {
    expect(chunkPathRule([LOCKFILE], [], {})(LOCKFILE)).toContain("updated by LarkCode");
  });
});

describe("the install step of a chunk's Verify line", () => {
  const manifest = (scripts: object, dependencies: object) => JSON.stringify({ scripts, dependencies });
  const verify = async (paths: string[], before: string, after: string) =>
    withInstallStep({ tryShowFile: async (sha) => (sha === "old" ? before : after) }, "Open the page.", {
      baseSha: "old",
      sha: "new",
      paths,
      setup: ["npm", "install"],
    });

  it("comes first when the chunk changes the project's packages", async () => {
    const expected = "Run `npm install` in the project first: this chunk changes its packages.\n\nOpen the page.";
    expect(await verify([LOCKFILE], "", "")).toBe(expected);
    expect(await verify(["package.json"], manifest({}, {}), manifest({}, { zod: "4" }))).toBe(expected);
    expect(await verify(["requirements.txt"], "", "")).toBe(expected);
  });

  it("is left out when only scripts or code change", async () => {
    expect(await verify(["package.json", "a.ts"], manifest({}, {}), manifest({ dev: "x" }, {}))).toBe("Open the page.");
  });
});
