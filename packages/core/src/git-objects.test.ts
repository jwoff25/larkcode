import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GitHelper } from "./git.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("GitHelper.commitFiles", () => {
  it("writes files over the base tree without touching the working tree, index or HEAD", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const head = git(root, "rev-parse", "HEAD");
    const helper = new GitHelper(root);

    const sha = await helper.commitFiles({
      base: head,
      files: [
        { path: "src/new.ts", content: "export const x = 1;\n" },
        { path: "README.md", content: "# changed\n" },
      ],
      message: "answer key",
    });

    expect(git(root, "rev-parse", `${sha}^`)).toBe(head);
    expect(git(root, "ls-tree", "-r", "--name-only", sha).split("\n")).toEqual(["README.md", "src/new.ts"]);
    expect(git(root, "show", `${sha}:src/new.ts`)).toBe("export const x = 1;");
    expect(git(root, "show", `${sha}:README.md`)).toBe("# changed");
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("keeps the mode of a file it overwrites", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await writeFile(join(root, "run.sh"), "#!/bin/sh\n");
    await chmod(join(root, "run.sh"), 0o755);
    git(root, "update-index", "--add", "--chmod=+x", "run.sh");
    git(root, "commit", "--quiet", "-m", "script");
    const helper = new GitHelper(root);

    const sha = await helper.commitFiles({
      base: "HEAD",
      files: [{ path: "run.sh", content: "#!/bin/sh\necho hi\n" }],
      message: "m",
    });

    expect(git(root, "ls-tree", sha, "run.sh")).toMatch(/^100755 blob/);
  });

  it("resolves paths from a project folder below the repository's top", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await mkdir(join(root, "app"));
    await writeFile(join(root, "app", "a.txt"), "a\n");
    git(root, "add", "app/a.txt");
    git(root, "commit", "--quiet", "-m", "app");
    const helper = new GitHelper(join(root, "app"));

    const sha = await helper.commitFiles({ base: "HEAD", files: [{ path: "b.txt", content: "b\n" }], message: "m" });

    expect(await helper.prefix()).toBe("app/");
    expect(await helper.listFilesAt(sha)).toEqual(["a.txt", "b.txt"]);
    expect(await helper.showFile(sha, "b.txt")).toBe("b\n");
  });
});

describe("GitHelper refs, diffs and worktrees", () => {
  it("counts added plus removed lines between commits", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const a = await helper.commitFiles({
      base: "HEAD",
      files: [{ path: "x.txt", content: "1\n2\n3\n" }],
      message: "a",
    });
    const b = await helper.commitFiles({
      base: a,
      files: [{ path: "x.txt", content: "1\nTWO\n3\n4\n" }],
      message: "b",
    });

    expect(await helper.changedLines(a, b)).toBe(3);
    expect(await helper.changedLines(b, b)).toBe(0);
  });

  it("deletes every ref under a prefix and leaves others alone", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const head = git(root, "rev-parse", "HEAD");
    await helper.updateRef("refs/stepwise/test/stages/001", head);
    await helper.updateRef("refs/stepwise/test/stages/002", head);
    await helper.updateRef("refs/stepwise/test/final", head);

    await helper.deleteRefs("refs/stepwise/test/stages/");
    await helper.deleteRefs("refs/stepwise/nothing-here/");

    expect(git(root, "for-each-ref", "--format=%(refname)", "refs/stepwise/")).toBe("refs/stepwise/test/final");
  });

  it("lists tracked and untracked files but not ignored ones", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await writeFile(join(root, ".gitignore"), "dist/\n");
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "out.js"), "");
    await writeFile(join(root, "new.ts"), "");

    expect((await new GitHelper(root).listFiles()).sort()).toEqual([".gitignore", "README.md", "new.ts"]);
  });

  it("adds a detached worktree, switches it cleanly between commits, and removes it", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const a = await helper.commitFiles({ base: "HEAD", files: [{ path: "a.txt", content: "a\n" }], message: "a" });
    const b = await helper.commitFiles({ base: "HEAD", files: [{ path: "b.txt", content: "b\n" }], message: "b" });
    const dir = join(await tempDir(), "wt");

    await helper.addWorktree(dir, a);
    await writeFile(join(dir, "leftover.txt"), "x");
    await new GitHelper(dir).checkoutClean(b);
    expect(git(dir, "ls-files", "--others")).toBe("");
    expect(git(dir, "ls-files")).toBe("README.md\nb.txt");

    await helper.removeWorktree(dir);
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(root, "status", "--porcelain")).toBe("");
  });
});
