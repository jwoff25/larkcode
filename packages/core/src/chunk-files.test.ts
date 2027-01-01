import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyChunk, checkpointWithout, takeBackWrittenFiles } from "./chunk-files.js";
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

describe("a fix taking the place of the chunk in the files", () => {
  const LOCKFILE = "package-lock.json";

  /** A project with a chunk in its files, a lockfile a tool has rewritten since, and a fix written without that chunk. */
  async function chunkWithFix() {
    const root = await makeRepoWithCommit(await tempDir());
    const git = new GitHelper(root);
    const write = (files: Record<string, string>) =>
      Promise.all(Object.entries(files).map(([path, content]) => writeFile(join(root, path), content)));
    const read = (path: string) => readFile(join(root, path), "utf8").catch(() => undefined);
    await write({ "a.mjs": "one\n" });
    const before = await git.checkpoint("before", "before");
    await write({ "a.mjs": "two\n", "b.mjs": "b\n", [LOCKFILE]: "locked\n" });
    const appliedSha = (await git.checkpoint("applied", "applied")).sha;
    const shown = {
      baseSha: before.sha,
      appliedSha,
      changes: ["a.mjs", "b.mjs", LOCKFILE].map((file) => ({ file })),
    };
    await write({ [LOCKFILE]: "locked by another npm\n" });
    const base = await checkpointWithout(git, await git.checkpoint("base", "base"), shown);
    const files = [
      { path: "a.mjs", content: "three\n" },
      { path: "c.mjs", content: "c\n" },
    ];
    const fix = {
      baseSha: base.sha,
      appliedSha: await git.commitFiles({ base: base.sha, files, message: "fix" }),
      changes: files.map(({ path }) => ({ file: path })),
    };
    return { git, root, write, read, before, base, shown, fix };
  }

  it("is written on the project without the chunk, and takes out what it no longer has", async () => {
    const { git, root, read, before, base, shown, fix } = await chunkWithFix();
    expect(await git.changedFiles(before.sha, base.sha, ["."])).toEqual([]);
    expect(await git.resolveRef(base.ref)).toBe(base.sha);
    expect(await read("b.mjs")).toBe("b\n");

    expect(await applyChunk(root, git, fix, shown)).toBeUndefined();

    expect(await read("a.mjs")).toBe("three\n");
    expect(await read("b.mjs")).toBeUndefined();
    expect(await read("c.mjs")).toBe("c\n");
    expect(await read(LOCKFILE)).toBeUndefined();
  });

  it("writes nothing over the user's change, and a half-written fix goes back to the chunk", async () => {
    const { git, root, write, read, shown, fix } = await chunkWithFix();
    await write({ "a.mjs": "three\n", "c.mjs": "c\n", "b.mjs": "mine\n" });

    expect(await applyChunk(root, git, fix, shown)).toBe("b.mjs");
    await takeBackWrittenFiles(root, git, fix, shown);

    expect(await read("a.mjs")).toBe("two\n");
    expect(await read("b.mjs")).toBe("mine\n");
    expect(await read("c.mjs")).toBeUndefined();
  });
});
