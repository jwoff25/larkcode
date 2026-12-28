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

  it("takes deleted files out of the tree, ignoring ones it doesn't have", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const files = [{ path: "src/new.ts", content: "x\n" }];
    const sha = await new GitHelper(root).commitFiles({
      base: "HEAD",
      files,
      deleted: ["README.md", "no"],
      message: "m",
    });
    expect(git(root, "ls-tree", "-r", "--name-only", sha)).toBe("src/new.ts");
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

  it("counts the lines in test files separately", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const sha = await helper.commitFiles({
      base: "HEAD",
      files: [
        { path: "src/x.ts", content: "1\n2\n" },
        { path: "src/x.test.ts", content: "1\n2\n3\n" },
        { path: "tests/helpers.py", content: "1\n" },
      ],
      message: "x",
    });

    expect(await helper.chunkLines("HEAD", sha)).toEqual({ total: 6, tests: 4 });
    expect(await helper.chunkLines("HEAD", sha, ["src"])).toEqual({ total: 5, tests: 3 });
  });

  it("deletes every ref under a prefix and leaves others alone", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const head = git(root, "rev-parse", "HEAD");
    await helper.updateRef("refs/larkcode/test/stages/001", head);
    await helper.updateRef("refs/larkcode/test/stages/002", head);
    await helper.updateRef("refs/larkcode/test/final", head);

    await helper.deleteRefs("refs/larkcode/test/stages/");
    await helper.deleteRefs("refs/larkcode/nothing-here/");

    expect(git(root, "for-each-ref", "--format=%(refname)", "refs/larkcode/")).toBe("refs/larkcode/test/final");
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

describe("GitHelper diffs between commits", () => {
  /** A repo with a project in `app/` (and LarkCode state in `app/.harness/`) plus two commits that differ. */
  async function twoCommits() {
    const root = await makeRepoWithCommit(await tempDir());
    const top = new GitHelper(root);
    const head = git(root, "rev-parse", "HEAD");
    const from = await top.commitFiles({
      base: head,
      files: [
        { path: "app/a.txt", content: "one\n" },
        { path: "app/.harness/cursor.json", content: "{}\n" },
      ],
      message: "from",
    });
    const to = await top.commitFiles({
      base: from,
      files: [
        { path: "app/a.txt", content: "two\n" },
        { path: "app/b.txt", content: "new\n" },
        { path: "app/.harness/cursor.json", content: "{ }\n" },
      ],
      message: "to",
    });
    await mkdir(join(root, "app"), { recursive: true });
    return { root, app: new GitHelper(join(root, "app")), from, to };
  }

  const project = [".", ":(exclude).harness"];

  it("lists and diffs changed files relative to the project folder, leaving out .harness/", async () => {
    const { app, from, to } = await twoCommits();

    expect(await app.changedFiles(from, to, project)).toEqual(["a.txt", "b.txt"]);
    const patch = await app.diff(from, to, ["a.txt"]);
    expect(patch).toMatch(/^diff --git a\/a\.txt b\/a\.txt\n/);
    expect(patch).toContain("-one\n+two\n");
    expect(patch.endsWith("\n")).toBe(true);
  });

  it("tells whether two commits differ outside .harness/", async () => {
    const { app, from, to } = await twoCommits();
    const onlyHarness = await app.commitFiles({
      base: from,
      files: [{ path: ".harness/cursor.json", content: "[]\n" }],
      message: "state only",
    });

    expect(await app.hasChanges(from, to, project)).toBe(true);
    expect(await app.hasChanges(from, onlyHarness, project)).toBe(false);
    expect(await app.diff(from, onlyHarness, project)).toBe("");
  });

  it("gives blob ids for a file at a commit and in the working tree, applying git's line-ending conversion", async () => {
    const { root, app, to } = await twoCommits();
    git(root, "config", "core.autocrlf", "true");
    const blob = await app.blobId(to, "b.txt");

    await writeFile(join(root, "app", "b.txt"), "new\r\n");
    expect(await app.workingBlobId("b.txt")).toBe(blob);
    await writeFile(join(root, "app", "b.txt"), "newer\n");
    expect(await app.workingBlobId("b.txt")).not.toBe(blob);
    expect(await app.workingBlobId("missing.txt")).toBeUndefined();
    expect(await app.workingBlobId("b.txt/inside")).toBeUndefined();
    expect(await app.blobId(to, "missing.txt")).toBeUndefined();
  });

  it("reads a file at a commit, or undefined when the commit doesn't have it", async () => {
    const { app, from, to } = await twoCommits();

    expect(await app.tryShowFile(to, "b.txt")).toBe("new\n");
    expect(await app.tryShowFile(from, "b.txt")).toBeUndefined();
  });
});
