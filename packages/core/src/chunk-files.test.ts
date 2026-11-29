import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyChunk } from "./chunk-files.js";
import { GitHelper } from "./git.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("applyChunk", () => {
  // Creating symbolic links on Windows needs admin rights or developer mode, which CI runners don't have.
  it.skipIf(process.platform === "win32")(
    "refuses a chunk file under a symbolic link with a clear message",
    async () => {
      const root = await makeRepoWithCommit(await tempDir());
      const git = new GitHelper(root);
      const baseSha = (await git.checkpoint("base", "base")).sha;
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src", "a.mjs"), "export const a = 1;\n");
      const appliedSha = (await git.checkpoint("applied", "applied")).sha;
      const outside = await tempDir();
      await rm(join(root, "src"), { recursive: true });
      await symlink(outside, join(root, "src"));

      await expect(applyChunk(root, git, { baseSha, appliedSha, changes: [{ file: "src/a.mjs" }] })).rejects.toThrow(
        "LarkCode won't write src/a.mjs: src is a symbolic link.",
      );
      expect(await readdir(outside)).toEqual([]);
    },
  );
});
