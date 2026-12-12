import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GitHelper } from "./git.js";
import {
  ensureGitignore,
  ensureProjectGit,
  GITIGNORE_FILE,
  GITIGNORE_HEADER,
  gitignoreMessage,
} from "./project-git.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const ALL_RULES = [".harness/", ".env", ".env.*", ".envrc", "node_modules/", ".DS_Store", "!.env.example"];

const readIgnore = (root: string) => readFile(join(root, GITIGNORE_FILE), "utf8");

describe("ensureProjectGit", () => {
  it("runs git init in a plain folder and writes the ignore rules", async () => {
    const root = await tempDir();
    const result = await ensureProjectGit(root);

    expect(result.createdRepo).toBe(true);
    expect(await new GitHelper(root).isRepo()).toBe(true);
    expect(result.gitignore).toEqual({ status: "created", added: ALL_RULES });
    expect(await readIgnore(root)).toBe(`${[GITIGNORE_HEADER, ...ALL_RULES].join("\n")}\n`);
  });

  it("uses the repository a project folder is already in", async () => {
    const top = await makeRepoWithCommit(await tempDir());
    const root = join(top, "app");
    await mkdir(root);
    const result = await ensureProjectGit(root);

    expect(result.createdRepo).toBe(false);
    expect(git(root, "rev-parse", "--show-toplevel")).toBe(git(top, "rev-parse", "--show-toplevel"));
    expect(await readIgnore(root)).toContain(".harness/");
  });

  it("makes git ignore the secrets and state, but not .env.example", async () => {
    const root = await tempDir();
    await ensureProjectGit(root);
    for (const file of [".env", ".env.local", ".envrc", ".DS_Store", ".harness/config.json", "node_modules/a/i.js"]) {
      expect(git(root, "check-ignore", "--no-index", file)).toBe(file);
    }
    expect(() => git(root, "check-ignore", "--no-index", ".env.example")).toThrow();
  });
});

describe("ensureGitignore", () => {
  it("appends only the missing rules, keeping the user's lines, and is a no-op the second time", async () => {
    const root = await tempDir();
    const original = "# mine\n/.harness\n.env*\ndist/";
    await writeFile(join(root, GITIGNORE_FILE), original);

    const first = await ensureGitignore(root);
    expect(first).toEqual({ status: "updated", added: ["node_modules/", ".DS_Store"] });
    expect(await readIgnore(root)).toBe(`${original}\n\n${GITIGNORE_HEADER}\nnode_modules/\n.DS_Store\n`);

    expect(await ensureGitignore(root)).toEqual({ status: "unchanged", added: [] });
    expect(await readIgnore(root)).toBe(`${original}\n\n${GITIGNORE_HEADER}\nnode_modules/\n.DS_Store\n`);
  });

  it("treats /x, x/ and **/x as the same rule and leaves a user's .env.example rule alone", async () => {
    const root = await tempDir();
    await writeFile(join(root, GITIGNORE_FILE), "**/node_modules\n.harness/**\n.DS_Store\n.env.example\n");

    const result = await ensureGitignore(root);
    expect(result.added).toEqual([".env", ".env.*", ".envrc"]);
  });

  it("keeps Windows line endings", async () => {
    const root = await tempDir();
    await writeFile(join(root, GITIGNORE_FILE), "dist/\r\n");
    await ensureGitignore(root);
    const text = await readIgnore(root);
    expect(text.startsWith(`dist/\r\n\r\n${GITIGNORE_HEADER}\r\n.harness/\r\n`)).toBe(true);
    expect(text.replaceAll("\r\n", "")).not.toContain("\n");
  });

  it("leaves a .gitignore that is a symbolic link alone", async (context) => {
    const root = await tempDir();
    const outside = join(await tempDir(), "elsewhere");
    await writeFile(outside, "x\n");
    try {
      await symlink(outside, join(root, GITIGNORE_FILE));
    } catch {
      context.skip(); // Windows without the right to make links
    }
    expect(await ensureGitignore(root)).toEqual({ status: "skipped", added: [] });
    expect(await readFile(outside, "utf8")).toBe("x\n");
  });
});

describe("gitignoreMessage", () => {
  it("says what changed, and nothing when nothing did", () => {
    expect(gitignoreMessage({ status: "created", added: [".harness/", ".env"] })).toBe(
      "Created .gitignore ignoring .harness/, .env",
    );
    expect(gitignoreMessage({ status: "updated", added: [".env"] })).toBe("Added .env to .gitignore");
    expect(gitignoreMessage({ status: "unchanged", added: [] })).toBeUndefined();
  });
});
