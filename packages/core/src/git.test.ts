import { existsSync } from "node:fs";
import { mkdir, readdir, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { LarkCodeError } from "./errors.js";
import { GitHelper, gitProcesses, MAX_CONCURRENT_GIT } from "./git.js";
import { projectStateDir } from "./state-dir.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("GitHelper", () => {
  it("keeps what tools built in a clean checkout, even when no .gitignore names it", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await mkdir(join(root, "crates", "engine", "target"), { recursive: true });
    await writeFile(join(root, "crates", "engine", "target", "built"), "");
    await writeFile(join(root, "crates", "engine", "Cargo.toml"), "[package]\n");
    git(root, "add", "crates/engine/Cargo.toml");
    git(root, "commit", "--quiet", "-m", "Start");
    await mkdir(join(root, "notes", "target"), { recursive: true });
    await writeFile(join(root, "notes", "target", "own.txt"), "");
    await writeFile(join(root, "left.txt"), "");
    await new GitHelper(root).checkoutClean("HEAD");
    expect(existsSync(join(root, "crates", "engine", "target", "built"))).toBe(true);
    expect(existsSync(join(root, "left.txt"))).toBe(false);
    // The name alone doesn't make it build output.
    expect(existsSync(join(root, "notes"))).toBe(false);
  });

  it("tells a repository from a plain folder", async () => {
    const plain = await tempDir();
    expect(await new GitHelper(plain).isRepo()).toBe(false);
    const repo = await makeRepoWithCommit(await tempDir());
    expect(await new GitHelper(repo).isRepo()).toBe(true);
  });

  it("reports no HEAD in a repository without commits, and undefined for missing refs", async () => {
    const root = await tempDir();
    const helper = new GitHelper(root);
    await helper.init();
    expect(await helper.headSha()).toBeUndefined();
    expect(await helper.resolveRef("refs/larkcode/checkpoints/nope")).toBeUndefined();
  });

  it("moves refs from before the rename to refs/larkcode/, keeping any that already exist there", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const head = git(root, "rev-parse", "HEAD");
    const other = git(root, "commit-tree", "-p", head, "-m", "other", `${head}^{tree}`);
    git(root, "update-ref", "refs/stepwise/checkpoints/init", head);
    git(root, "update-ref", "refs/stepwise/answer-key/stages/001", head);
    git(root, "update-ref", "refs/stepwise/answer-key/final", head);
    git(root, "update-ref", "refs/larkcode/answer-key/final", other);

    expect(await new GitHelper(root).resolveRef("refs/larkcode/checkpoints/init")).toBe(head);
    expect(git(root, "for-each-ref", "--format=%(refname) %(objectname)", "refs/larkcode/", "refs/stepwise/")).toBe(
      [
        `refs/larkcode/answer-key/final ${other}`,
        `refs/larkcode/answer-key/stages/001 ${head}`,
        `refs/larkcode/checkpoints/init ${head}`,
      ].join("\n"),
    );
  });

  it("resolves HEAD to the current commit", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    expect(await new GitHelper(root).headSha()).toBe(git(root, "rev-parse", "HEAD"));
  });

  it("keeps LarkCode's state in a checkpoint only, but never an interrupted step's resume journal", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await mkdir(projectStateDir(root), { recursive: true });
    await writeFile(join(projectStateDir(root), "cursor.json"), "{}\n");
    await writeFile(join(projectStateDir(root), "resume.json"), "{}\n");

    const { sha } = await new GitHelper(root).checkpoint("c1", "snapshot");

    const files = git(root, "ls-tree", "-r", "--name-only", sha).split("\n");
    expect(files).toContain(".harness/cursor.json");
    expect(files).not.toContain(".harness/resume.json");
    expect(await readdir(root)).toEqual([".git", "README.md"]);
  });

  it("can tell two commits with the same files apart from their trees", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const head = git(root, "rev-parse", "HEAD");
    const again = git(root, "commit-tree", "-p", head, "-m", "again", `${head}^{tree}`);
    const helper = new GitHelper(root);
    expect(await helper.treeOf(again)).toBe(await helper.treeOf(head));
  });

  it("includes untracked and modified files in a checkpoint without staging them", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await writeFile(join(root, "README.md"), "# changed\n");
    await writeFile(join(root, "new.ts"), "export {};\n");
    const { sha } = await new GitHelper(root).checkpoint("c1", "snapshot");

    expect(git(root, "show", `${sha}:README.md`)).toBe("# changed");
    expect(git(root, "show", `${sha}:new.ts`)).toBe("export {};");
    expect(git(root, "status", "--porcelain")).toBe(" M README.md\n?? new.ts");
  });

  it("commits as the user when they have an identity, and as LarkCode otherwise", async () => {
    const withUser = await makeRepoWithCommit(await tempDir());
    const userCheckpoint = await new GitHelper(withUser).checkpoint("c1", "snapshot");
    expect(git(withUser, "log", "-1", "--format=%an <%ae>", userCheckpoint.sha)).toBe("Test User <test@example.com>");

    const anonymous = await tempDir();
    const helper = new GitHelper(anonymous);
    await helper.init();
    await writeFile(join(anonymous, "a.txt"), "a\n");
    const fallback = await helper.checkpoint("c1", "snapshot");
    expect(git(anonymous, "log", "-1", "--format=%an <%ae>", fallback.sha)).toBe("LarkCode <larkcode@localhost>");
  });

  it("takes the last name when user.name is set more than once, and falls back only for the missing email", async () => {
    const root = await tempDir();
    git(root, "init", "--quiet");
    git(root, "config", "user.name", "First Name");
    git(root, "config", "--add", "user.name", "Last Name");
    await writeFile(join(root, "a.txt"), "a\n");
    const { sha } = await new GitHelper(root).checkpoint("c1", "snapshot");
    expect(git(root, "log", "-1", "--format=%an <%ae>", sha)).toBe("Last Name <larkcode@localhost>");
  });

  it("does not try to sign checkpoints even when commit signing is on", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    git(root, "config", "commit.gpgSign", "true");
    git(root, "config", "gpg.program", "false-gpg-that-does-not-exist");
    const { sha, ref } = await new GitHelper(root).checkpoint("c1", "snapshot");
    expect(git(root, "rev-parse", ref)).toBe(sha);
  });

  it("moves a checkpoint ref when the same label is reused", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const first = await helper.checkpoint("c1", "first");
    await writeFile(join(root, "b.txt"), "b\n");
    const second = await helper.checkpoint("c1", "second");
    expect(second.sha).not.toBe(first.sha);
    expect(await helper.resolveRef("refs/larkcode/checkpoints/c1")).toBe(second.sha);
  });

  it.each(["", "../escape", "a b", "-flag", "x/y", "a..b", "x.lock"])(
    "rejects the checkpoint label %j",
    async (label) => {
      const root = await makeRepoWithCommit(await tempDir());
      await expect(new GitHelper(root).checkpoint(label, "m")).rejects.toThrow(/Invalid checkpoint label/);
    },
  );

  it("turns git failures into LarkCodeError with git's message", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    git(root, "config", "core.bare", "maybe");
    const err = await new GitHelper(root).headSha().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LarkCodeError);
    expect(String(err)).toMatch(/git rev-parse failed \(exit \d+\)/);
  });

  // Creating symbolic links on Windows needs admin rights or developer mode, which CI runners don't have.
  it.skipIf(process.platform === "win32")(
    "finds no file under a path whose parent is a symbolic link or a file, rather than failing",
    async () => {
      const root = await makeRepoWithCommit(await tempDir());
      await mkdir(join(root, "real"));
      await writeFile(join(root, "real", "a.txt"), "a\n");
      await symlink("real", join(root, "src"));
      const { sha } = await new GitHelper(root).checkpoint("c1", "snapshot");
      const helper = new GitHelper(root);

      expect(await helper.tryShowFile(sha, "real/a.txt")).toBe("a\n");
      expect(await helper.tryShowFile(sha, "src/a.txt")).toBeUndefined();
      expect(await helper.tryShowFile(sha, "README.md/x")).toBeUndefined();
      expect(await helper.tryShowFile(sha, "real")).toBeUndefined();
      expect(await helper.tryShowFile(sha, "missing.txt")).toBeUndefined();
    },
  );

  it("lists project files without the folder of an untracked nested repository", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const nested = join(root, "vendor", "lib");
    await mkdir(nested, { recursive: true });
    git(nested, "init", "--quiet");
    await writeFile(join(nested, "x.txt"), "x\n");
    await writeFile(join(root, "new.txt"), "n\n");

    expect((await new GitHelper(root).listFiles()).sort()).toEqual(["README.md", "new.txt"]);
  });

  it("lists a checkpoint's files without a nested repository it holds as a submodule entry", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const nested = join(root, "vendor", "lib");
    await mkdir(nested, { recursive: true });
    await makeRepoWithCommit(nested);
    const helper = new GitHelper(root);
    const { sha } = await helper.checkpoint("c1", "snapshot");

    expect(git(root, "ls-tree", "-r", sha)).toMatch(/commit [0-9a-f]+\tvendor\/lib/);
    expect(await helper.listFilesAt(sha)).toEqual(["README.md"]);
  });

  it("reads a commit's files once, but looks again when a ref is asked for by name", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const first = (await helper.headSha()) ?? "";
    expect(await helper.listFilesAt("HEAD")).toEqual(["README.md"]);
    expect(await helper.listFilesAt(first)).toEqual(["README.md"]);

    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "a.mjs"), "export const a = 1;\n");
    git(root, "add", "src");
    git(root, "commit", "--quiet", "-m", "second");

    expect(await helper.listFilesAt("HEAD")).toEqual(["README.md", "src/a.mjs"]);
    expect(await helper.listFilesAt(first)).toEqual(["README.md"]);
    expect(await helper.tryShowFile("HEAD", "src/a.mjs")).toBe("export const a = 1;\n");
    expect(await helper.tryShowFile("HEAD", "src")).toBeUndefined();
    expect(await helper.tryShowFile(first, "src/a.mjs")).toBeUndefined();
  });

  it("reports a missing folder as a LarkCodeError", async () => {
    const missing = join(await tempDir(), "missing");
    await expect(new GitHelper(missing).isRepo()).rejects.toThrow(/Could not run git in/);
  });

  // Approving a chunk whose edits include an unignored node_modules asked for one diff per file, thousands of git
  // processes at once, and on macOS every spawn then failed with "spawn EBADF".
  it("runs only a few git processes at once, however many calls are made together", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const helper = new GitHelper(root);
    const head = git(root, "rev-parse", "HEAD");
    const shas = await Promise.all(Array.from({ length: 200 }, () => helper.resolveRef("HEAD")));
    expect(shas).toEqual(Array.from({ length: 200 }, () => head));
    expect(gitProcesses.peak).toBe(MAX_CONCURRENT_GIT);
  });

  // A project with no .gitignore, where a chunk's npm install put thousands of files in node_modules: the approval
  // checkpoint copied them all, and reviewing them broke the approval.
  it("sees a change of the same length made in the same moment as the user's git add", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    // Leaves only the file's length and time to go by, as when both writes fall in one tick of the clock.
    git(root, "config", "core.trustctime", "false");
    const moment = new Date("2026-01-01T00:00:00Z");
    const write = async (text: string) => {
      await writeFile(join(root, "a.js"), text);
      await utimes(join(root, "a.js"), moment, moment);
    };
    await write("v1\n");
    git(root, "add", "a.js");
    await utimes(join(root, ".git", "index"), moment, moment);
    await write("v2\n");

    const helper = new GitHelper(root);
    const { sha } = await helper.checkpoint("same", "same");

    expect(await helper.showFile(sha, "a.js")).toBe("v2\n");
  });

  it("leaves untracked dependency, build and cache folders out of checkpoints and file lists, without a .gitignore", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const files: Record<string, string> = {
      "package.json": "{}",
      "node_modules/left-pad/index.js": "module.exports = 1;\n",
      "client/node_modules/vite/index.js": "export {};\n",
      ".venv/pyvenv.cfg": "home = /usr/bin\n",
      "app/__pycache__/main.pyc": "x",
      "dist/bundle.js": "bundle\n",
      "build/icon.svg": "<svg/>\n",
      "src/app.js": "console.log(1);\n",
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(root, dirname(path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    // A folder the user has committed stays theirs, and its changes still go into checkpoints.
    await mkdir(join(root, "vendor"), { recursive: true });
    await writeFile(join(root, "vendor", "kept.js"), "v1\n");
    await writeFile(join(root, "go.mod"), "module demo\n");
    git(root, "add", "vendor/kept.js");
    git(root, "commit", "--quiet", "-m", "vendor");
    await writeFile(join(root, "vendor", "kept.js"), "v2\n");
    await writeFile(join(root, "vendor", "new.js"), "new\n");

    const helper = new GitHelper(root);
    const expected = ["README.md", "build/icon.svg", "go.mod", "package.json", "src/app.js", "vendor/kept.js"];
    expect(await helper.listFiles()).toEqual(expected);
    const { sha } = await helper.checkpoint("deps", "deps");
    expect(await helper.listFilesAt(sha)).toEqual(expected);
    expect(await helper.showFile(sha, "vendor/kept.js")).toBe("v2\n");
  });
});
