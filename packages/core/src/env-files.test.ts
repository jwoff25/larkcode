import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CheckWorktree } from "./checks.js";
import { commitApprovedChunk } from "./chunk-commits.js";
import { applyChunk, unapplyChunk } from "./chunk-files.js";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { fillEnvValues, HIDDEN_ENV_VALUE, hideEnvLine, hideEnvValues, isEnvFile } from "./env-files.js";
import { GitHelper } from "./git.js";
import { initHarness } from "./init.js";
import { ProjectExplorer, workingTreeSource } from "./project-tools.js";
import { workingTreeReader } from "./snapshot.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const REAL = [
  "# Keys",
  "OPENAI_API_KEY=sk-real-123",
  "export PORT = 3000",
  "EMPTY=",
  'PRIVATE_KEY="-----BEGIN KEY-----',
  "abc123secret",
  '-----END KEY-----"',
  "",
].join("\n");

describe("isEnvFile", () => {
  it.each([".env", "a/.env.local", ".ENV.production"])("%s hides its values", (path) => {
    expect(isEnvFile(path)).toBe(true);
  });
  it.each([".env.example", "web/.env.example", ".envrc", "env.ts", "src/.environment"])("%s is ordinary", (path) => {
    expect(isEnvFile(path)).toBe(false);
  });
});

describe("hideEnvValues and fillEnvValues", () => {
  it("hides every value, multi-line ones included, and keeps names, comments and layout", () => {
    expect(hideEnvValues(REAL)).toBe(
      [
        "# Keys",
        `OPENAI_API_KEY=${HIDDEN_ENV_VALUE}`,
        `export PORT = ${HIDDEN_ENV_VALUE}`,
        "EMPTY=",
        `PRIVATE_KEY=${HIDDEN_ENV_VALUE}`,
        "",
      ].join("\n"),
    );
    expect(hideEnvValues(REAL)).not.toMatch(/sk-real|3000|abc123secret|BEGIN/);
  });

  it("puts the user's values back, so hiding then filling gives the file back exactly", () => {
    expect(fillEnvValues(hideEnvValues(REAL), REAL)).toBe(REAL);
  });

  it("keeps the user's values when a model rewrites the file, and leaves a new hidden key empty", () => {
    const written = [
      `OPENAI_API_KEY=${HIDDEN_ENV_VALUE}`,
      `export PORT = ${HIDDEN_ENV_VALUE}`,
      "DEBATE_ROUNDS=3",
      `ANTHROPIC_API_KEY=${HIDDEN_ENV_VALUE}`,
      "",
    ].join("\n");

    expect(fillEnvValues(written, REAL)).toBe(
      ["OPENAI_API_KEY=sk-real-123", "export PORT = 3000", "DEBATE_ROUNDS=3", "ANTHROPIC_API_KEY=", ""].join("\n"),
    );
    expect(fillEnvValues(written, undefined)).toContain("OPENAI_API_KEY=\n");
  });

  it("shows a lone line hidden, and drops one that may be inside a multi-line value", () => {
    expect(hideEnvLine("API_KEY=sk-1")).toBe(`API_KEY=${HIDDEN_ENV_VALUE}`);
    expect(hideEnvLine("# the key")).toBe("# the key");
    expect(hideEnvLine("abc123secret")).toBeUndefined();
  });
});

/** A repository whose .gitignore ignores env files, as LarkCode sets it up, with a real .env. */
async function projectWithEnv(): Promise<string> {
  const root = await makeRepoWithCommit(await tempDir());
  await writeFile(join(root, ".gitignore"), ".env\n.env.*\n!.env.example\n");
  git(root, "add", ".gitignore");
  git(root, "commit", "-q", "-m", "ignore env files");
  await writeFile(join(root, ".env"), REAL);
  return root;
}

describe("env files in the project", () => {
  it("lists ignored env files, reads them hidden, and checkpoints them hidden", async () => {
    const root = await projectWithEnv();
    await mkdir(join(root, "web"));
    await writeFile(join(root, "web", "index.ts"), "export {};\n");
    await writeFile(join(root, "web", ".env.local"), "TOKEN=t-1\n");
    const helper = new GitHelper(root);

    expect(await helper.listFiles()).toEqual(expect.arrayContaining([".env", "web/.env.local", "web/index.ts"]));
    expect(await workingTreeReader(root)(".env")).toBe(hideEnvValues(REAL));

    const { sha } = await helper.checkpoint("c1", "snapshot");
    expect(await helper.showFile(sha, ".env")).toBe(hideEnvValues(REAL));
    expect(await helper.showFile(sha, "web/.env.local")).toBe(`TOKEN=${HIDDEN_ENV_VALUE}\n`);
    expect(await helper.workingBlobId(".env")).toBe(await helper.blobId(sha, ".env"));
    expect(git(root, "status", "--porcelain")).toBe("?? web/");
  });

  it("writes a chunk's change to .env with the user's values, and going back keeps them too", async () => {
    const root = await projectWithEnv();
    await initHarness(root);
    const helper = new GitHelper(root);
    const base = await helper.checkpoint("base", "base");
    const chunkEnv = `${await helper.showFile(base.sha, ".env")}DEBATE_ROUNDS=3\n`;
    const appliedSha = await helper.commitFiles({
      base: base.sha,
      files: [{ path: ".env", content: chunkEnv }],
      message: "chunk",
    });
    const chunk = { id: "001", baseSha: base.sha, appliedSha, changes: [{ file: ".env" }] };

    expect(await applyChunk(root, helper, chunk)).toBeUndefined();
    expect(await readFile(join(root, ".env"), "utf8")).toBe(`${REAL}DEBATE_ROUNDS=3\n`);
    // The value the chunk wrote stays visible, so the file reads as the chunk has it: no edit to review.
    const approval = await helper.checkpoint("approval", "approval");
    expect(await helper.hasChanges(appliedSha, approval.sha, PROJECT_PATHSPEC)).toBe(false);

    // The user changes a value: LarkCode doesn't see it as an edit, and going back keeps it.
    await writeFile(join(root, ".env"), `${REAL.replace("sk-real-123", "sk-new-456")}DEBATE_ROUNDS=3\n`);
    expect(await unapplyChunk(root, helper, chunk, "refuse")).toEqual([".env"]);
    expect(await readFile(join(root, ".env"), "utf8")).toBe(REAL.replace("sk-real-123", "sk-new-456"));
  });

  it("runs checks with the user's values in the env files", async () => {
    const root = await projectWithEnv();
    const helper = new GitHelper(root);
    const { sha } = await helper.checkpoint("base", "base");
    const build = [
      process.execPath,
      "-e",
      "if (!require('fs').readFileSync('.env', 'utf8').includes('sk-real-123')) process.exit(1)",
    ];
    const worktree = new CheckWorktree(helper, { checks: { build }, env: { PATH: process.env.PATH ?? "" } });
    try {
      expect(await worktree.run(sha, ["build"])).toMatchObject({ ok: true, passed: ["build"] });
    } finally {
      await worktree.dispose();
    }
  });

  it("leaves env files out of the commit on the user's branch", async () => {
    const root = await projectWithEnv();
    const helper = new GitHelper(root);
    const before = await helper.checkpoint("before", "before");
    await writeFile(join(root, ".env"), `${REAL}NEW_KEY=1\n`);
    await writeFile(join(root, "a.ts"), "export {};\n");
    const after = await helper.checkpoint("after", "after");

    const result = await commitApprovedChunk(helper, {
      fromSha: before.sha,
      toSha: after.sha,
      chunkId: "001",
      title: "Start",
    });

    expect(result).toMatchObject({ outcome: "committed", files: ["a.ts"] });
    expect(git(root, "show", "--format=", "--name-only", "HEAD")).toBe("a.ts");
  });

  it("never shows a value in a search", async () => {
    // A project that commits its .env, so search reaches it.
    const root = await makeRepoWithCommit(await tempDir());
    await writeFile(join(root, ".env"), REAL);
    git(root, "add", ".env");
    git(root, "commit", "-q", "-m", "a tracked .env");
    const helper = new GitHelper(root);
    const explorer = new ProjectExplorer(workingTreeSource(helper, root, await helper.listFiles()), {
      isComplete: false,
    });

    await explorer.explore(
      async () => ({
        tools: [{ tool: "search", path: "", pattern: "KEY|secret", startLine: 0, endLine: 0 }],
        say: "",
      }),
      { role: "planner", messages: [] },
    );

    const found = explorer.results.map((r) => r.output).join("\n");
    expect(found).toContain(`OPENAI_API_KEY=${HIDDEN_ENV_VALUE}`);
    expect(found).not.toMatch(/sk-real|abc123secret|BEGIN KEY/);
  });
});
