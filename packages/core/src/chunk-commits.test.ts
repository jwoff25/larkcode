import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type ChunkCommitResult,
  chunkCommitMessage,
  commitApprovedChunk,
  listChunkCommits,
  revertChunkCommit,
} from "./chunk-commits.js";
import { GitHelper } from "./git.js";
import { initHarness } from "./init.js";
import { setChatMode } from "./read-only.js";
import { HarnessStore } from "./store.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

/** Writes (or, for null, deletes) files below `root`. */
async function writeFiles(root: string, files: Record<string, string | null>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, ...path.split("/"));
    if (content === null) await rm(full, { force: true });
    else {
      await mkdir(join(full, ".."), { recursive: true });
      await writeFile(full, content);
    }
  }
}

let label = 0;

/** Changes `files` between two checkpoints and commits them as an approved chunk, as approval does. */
async function approveChunk(
  root: string,
  files: Record<string, string | null>,
  chunk: { id: string; title: string },
): Promise<ChunkCommitResult> {
  const helper = new GitHelper(root);
  const before = await helper.checkpoint(`before-${++label}`, "before");
  await writeFiles(root, files);
  const after = await helper.checkpoint(`after-${label}`, "after");
  return commitApprovedChunk(new GitHelper(root), {
    fromSha: before.sha,
    toSha: after.sha,
    chunkId: chunk.id,
    title: chunk.title,
  });
}

const read = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");

describe("commitApprovedChunk", () => {
  it("commits only the chunk's files on the current branch, leaving other changes and the staging area alone", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const first = git(root, "rev-parse", "HEAD");
    await writeFiles(root, { "notes.txt": "mine\n", "staged.txt": "staged\n" });
    git(root, "add", "staged.txt");

    const result = await approveChunk(
      root,
      { "src/a.ts": "export const a = 1;\n", "README.md": "# new\n" },
      {
        id: "001",
        title: "add the first module",
      },
    );

    expect(result).toEqual({
      outcome: "committed",
      sha: git(root, "rev-parse", "HEAD"),
      files: ["README.md", "src/a.ts"],
    });
    expect(git(root, "rev-parse", "HEAD~1")).toBe(first);
    expect(git(root, "log", "-1", "--format=%B")).toBe("Add the first module\n\nLarkCode-Chunk: 001");
    expect(git(root, "show", "--format=", "--name-only", "HEAD")).toBe("README.md\nsrc/a.ts");
    expect(git(root, "rev-parse", "--abbrev-ref", "HEAD")).not.toBe("HEAD");
    expect(git(root, "status", "--porcelain")).toBe("A  staged.txt\n?? notes.txt");
  });

  it("leaves LarkCode's own state out of the commit", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await initHarness(root);

    await approveChunk(root, { "src/a.ts": "export {};\n" }, { id: "001", title: "Start" });

    expect(git(root, "show", "--format=", "--name-only", "HEAD")).toBe("src/a.ts");
  });

  it("commits nothing when HEAD already has the chunk's files", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await approveChunk(root, { "a.txt": "a\n" }, { id: "001", title: "Add a" });
    const head = git(root, "rev-parse", "HEAD");
    const helper = new GitHelper(root);
    const base = await helper.checkpoint("again-base", "base");

    // As when a chunk is approved again after going back: the same change, already committed.
    const result = await commitApprovedChunk(helper, {
      fromSha: `${head}~1`,
      toSha: base.sha,
      chunkId: "001",
      title: "Add a",
    });

    expect(result).toEqual({ outcome: "unchanged" });
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
  });

  it("commits deleted files as deletions", async () => {
    const root = await makeRepoWithCommit(await tempDir());

    await approveChunk(root, { "README.md": null }, { id: "001", title: "Drop the readme" });

    expect(git(root, "show", "--format=", "--name-status", "HEAD")).toBe("D\tREADME.md");
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("makes the first commit in a repository without one", async () => {
    const root = await tempDir();
    git(root, "init", "--quiet");
    git(root, "config", "user.name", "Test User");
    git(root, "config", "user.email", "test@example.com");

    const result = await approveChunk(root, { "a.txt": "a\n" }, { id: "001", title: "Add a" });

    expect(result.outcome).toBe("committed");
    expect(git(root, "log", "--format=%s")).toBe("Add a");
  });

  it("commits a project that sits in a folder of a bigger repository", async () => {
    const top = await makeRepoWithCommit(await tempDir());
    const root = join(top, "app");
    await mkdir(root);

    const result = await approveChunk(root, { "src/a.ts": "export {};\n" }, { id: "001", title: "Add a" });

    expect(result).toMatchObject({ outcome: "committed", files: ["src/a.ts"] });
    expect(git(top, "show", "--format=", "--name-only", "HEAD")).toBe("app/src/a.ts");
    expect(await listChunkCommits(root)).toMatchObject([{ chunkId: "001", files: [{ path: "src/a.ts" }] }]);
  });

  it("skips the commit while git is in the middle of a merge", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const head = git(root, "rev-parse", "HEAD");
    await writeFile(join(root, ".git", "MERGE_HEAD"), `${head}\n`);

    const result = await approveChunk(root, { "a.txt": "a\n" }, { id: "001", title: "Add a" });

    expect(result).toEqual({ outcome: "skipped", reason: "git is in the middle of a merge" });
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
  });
});

describe("chunkCommitMessage", () => {
  it("uses the chunk's title as the subject and its id as a trailer", () => {
    expect(chunkCommitMessage("007", " parse the config ")).toBe("Parse the config\n\nLarkCode-Chunk: 007\n");
  });
});

/** A repository with two chunk commits: 001 adds a.txt and changes README.md, 002 adds b.txt. */
async function twoChunks(): Promise<{ root: string; first: string; second: string }> {
  const root = await makeRepoWithCommit(await tempDir());
  await approveChunk(
    root,
    { "a.txt": "one\ntwo\nthree\nfour\nfive\n", "README.md": "# demo\nmore\n" },
    {
      id: "001",
      title: "Add a",
    },
  );
  const first = git(root, "rev-parse", "HEAD");
  await approveChunk(root, { "b.txt": "b\n" }, { id: "002", title: "Add b" });
  return { root, first, second: git(root, "rev-parse", "HEAD") };
}

describe("listChunkCommits", () => {
  it("lists the chunk commits newest first with their files, ignoring the user's own commits", async () => {
    const { root, first, second } = await twoChunks();
    await writeFile(join(root, "own.txt"), "mine\n");
    git(root, "add", "own.txt");
    git(root, "commit", "--quiet", "-m", "My own commit");

    expect(await listChunkCommits(root)).toEqual([
      {
        sha: second,
        parent: first,
        chunkId: "002",
        title: "Add b",
        date: expect.any(String),
        files: [{ path: "b.txt", status: "added", reverted: false }],
        reverted: "none",
      },
      {
        sha: first,
        parent: expect.any(String),
        chunkId: "001",
        title: "Add a",
        date: expect.any(String),
        files: [
          { path: "README.md", status: "modified", reverted: false },
          { path: "a.txt", status: "added", reverted: false },
        ],
        reverted: "none",
      },
    ]);
  });

  it("is empty outside a repository and before the first commit", async () => {
    expect(await listChunkCommits(await tempDir())).toEqual([]);
    const empty = await tempDir();
    git(empty, "init", "--quiet");
    expect(await listChunkCommits(empty)).toEqual([]);
  });
});

describe("revertChunkCommit", () => {
  it("undoes a whole chunk with a new commit and puts its files back", async () => {
    const { root, first } = await twoChunks();

    const result = await revertChunkCommit(root, { commit: first.slice(0, 7) });

    expect(result).toEqual({ sha: git(root, "rev-parse", "HEAD"), files: ["README.md", "a.txt"] });
    expect(await read(root, "README.md")).toBe("# demo\n");
    await expect(read(root, "a.txt")).rejects.toThrow(/ENOENT/);
    expect(await read(root, "b.txt")).toBe("b\n");
    expect(git(root, "log", "-1", "--format=%B")).toBe(
      `Revert "Add a"\n\nThis undoes LarkCode chunk 001 (${first.slice(0, 12)}).\n\nLarkCode-Reverts: ${first}`,
    );
    expect(git(root, "status", "--porcelain")).toBe("");
    const listed = await listChunkCommits(root);
    expect(listed.find((c) => c.sha === first)).toMatchObject({
      reverted: "all",
      files: [{ reverted: true }, { reverted: true }],
    });
  });

  it("undoes one file of a chunk and leaves the rest", async () => {
    const { root, first } = await twoChunks();

    const result = await revertChunkCommit(root, { commit: first, files: ["README.md"] });

    expect(result.files).toEqual(["README.md"]);
    expect(await read(root, "README.md")).toBe("# demo\n");
    expect(await read(root, "a.txt")).toBe("one\ntwo\nthree\nfour\nfive\n");
    expect(git(root, "log", "-1", "--format=%s")).toBe('Revert "Add a" in README.md');
    expect((await listChunkCommits(root)).find((c) => c.sha === first)).toMatchObject({
      reverted: "some",
      files: [
        { path: "README.md", reverted: true },
        { path: "a.txt", reverted: false },
      ],
    });
    await expect(revertChunkCommit(root, { commit: first, files: ["README.md"] })).rejects.toThrow(/already reverted/);
  });

  it("keeps later changes to a file when taking a chunk's change out of it", async () => {
    const { root, first } = await twoChunks();
    await approveChunk(root, { "a.txt": "one\ntwo\nthree\nfour\nfive\nsix\n" }, { id: "003", title: "Grow a" });
    const third = git(root, "rev-parse", "HEAD");
    await approveChunk(root, { "a.txt": "zero\none\ntwo\nthree\nfour\nfive\nsix\n" }, { id: "004", title: "Prefix a" });

    await revertChunkCommit(root, { commit: third });

    expect(await read(root, "a.txt")).toBe("zero\none\ntwo\nthree\nfour\nfive\n");
    expect(first).not.toBe(third);
  });

  it("refuses when later changes conflict with undoing the chunk", async () => {
    const { root, first } = await twoChunks();
    await approveChunk(root, { "README.md": "# demo\nchanged\n" }, { id: "003", title: "Change readme" });
    const head = git(root, "rev-parse", "HEAD");

    await expect(revertChunkCommit(root, { commit: first, files: ["README.md"] })).rejects.toThrow(
      /Later changes to README\.md overlap "Add a"/,
    );
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
  });

  it("refuses a file with changes that aren't committed, and changes nothing", async () => {
    const { root, first } = await twoChunks();
    await writeFile(join(root, "a.txt"), "edited\n");

    await expect(revertChunkCommit(root, { commit: first })).rejects.toThrow(
      /a\.txt has changes that aren't committed/,
    );
    expect(await read(root, "README.md")).toBe("# demo\nmore\n");
  });

  it("refuses a file the chunk didn't change and a commit that isn't a chunk", async () => {
    const { root, first } = await twoChunks();

    await expect(revertChunkCommit(root, { commit: first, files: ["b.txt"] })).rejects.toThrow(
      /"Add a" didn't change b\.txt/,
    );
    const userCommit = git(root, "rev-list", "--max-parents=0", "HEAD");
    await expect(revertChunkCommit(root, { commit: userCommit })).rejects.toThrow(
      /isn't one of LarkCode's chunk commits/,
    );
  });

  it("refuses in explain mode", async () => {
    const { root, first } = await twoChunks();
    await initHarness(root);
    await setChatMode(new HarnessStore(root), "explain");

    await expect(revertChunkCommit(root, { commit: first })).rejects.toThrow(/Explain mode is read-only/);
  });

  it("brings back a file the chunk deleted", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await approveChunk(root, { "README.md": null }, { id: "001", title: "Drop the readme" });

    await revertChunkCommit(root, { commit: git(root, "rev-parse", "HEAD") });

    expect(await read(root, "README.md")).toBe("# demo\n");
    expect(git(root, "status", "--porcelain")).toBe("");
  });
});
