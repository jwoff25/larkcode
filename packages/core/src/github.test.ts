import { describe, expect, it } from "vitest";
import { GitHubClient, GitHubError, githubToken, parseRepoRef } from "./github.js";
import { describeRepository, parseGitHubAction } from "./github-tools.js";
import { fakeGitHub } from "./test-utils.js";

const base64 = (text: string) => Buffer.from(text).toString("base64");

describe("parseRepoRef", () => {
  it("reads owner/repo, a ref and github.com addresses", () => {
    expect(parseRepoRef("acme/app")).toEqual({ owner: "acme", repo: "app" });
    expect(parseRepoRef(" acme/app@dev ")).toEqual({ owner: "acme", repo: "app", ref: "dev" });
    expect(parseRepoRef("https://github.com/acme/app.git")).toEqual({ owner: "acme", repo: "app" });
    expect(parseRepoRef("github.com/acme/app/tree/feature/x")).toEqual({
      owner: "acme",
      repo: "app",
      ref: "feature/x",
    });
    expect(parseRepoRef("git@github.com:acme/my.lib.git")).toEqual({ owner: "acme", repo: "my.lib" });
  });

  it("refuses anything else", () => {
    for (const bad of ["acme", "acme/app/extra", "-acme/app", "acme/..", "acme/app@", "acme/a b", "../etc/passwd"]) {
      expect(() => parseRepoRef(bad), bad).toThrow(/isn't/);
    }
  });
});

describe("githubToken", () => {
  it("reads GITHUB_TOKEN, then GH_TOKEN", () => {
    expect(githubToken({ GITHUB_TOKEN: " ghp_a ", GH_TOKEN: "ghp_b" })).toBe("ghp_a");
    expect(githubToken({ GH_TOKEN: "ghp_b" })).toBe("ghp_b");
    expect(githubToken({ GITHUB_TOKEN: "  " })).toBeUndefined();
  });
});

describe("GitHubClient", () => {
  it("sends the token and reads a file's text", async () => {
    const github = fakeGitHub({
      "GET /repos/acme/app/contents/src/a.ts?ref=dev": {
        type: "file",
        name: "a.ts",
        path: "src/a.ts",
        sha: "abc",
        size: 6,
        encoding: "base64",
        content: base64("hello\n"),
      },
    });
    const client = new GitHubClient({ token: "ghp_secret", fetch: github.fetch });

    const file = await client.contents({ owner: "acme", repo: "app", ref: "dev" }, "src/a.ts");

    expect(file).toEqual({ path: "src/a.ts", sha: "abc", size: 6, text: "hello\n" });
    expect(github.seen[0]?.auth).toBe("Bearer ghp_secret");
  });

  it("reads without a token, and says a 404 may be a private repository", async () => {
    const github = fakeGitHub({});
    const client = new GitHubClient({ fetch: github.fetch });

    const error = await client.repo({ owner: "acme", repo: "secret" }).catch((err: unknown) => err);

    expect(github.seen[0]?.auth).toBeNull();
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(404);
    expect((error as Error).message).toMatch(/private: connect a GitHub token/);
  });

  it("explains a refused token without repeating it", async () => {
    const github = fakeGitHub({ "GET /user": [401, { message: "Bad credentials" }] });
    const error = (await new GitHubClient({ token: "ghp_secret", fetch: github.fetch })
      .user()
      .catch((err: unknown) => err)) as Error;
    expect(error.message).toMatch(/expired or been revoked/);
    expect(error.message).not.toContain("ghp_secret");
  });

  it("refuses paths that would reach another endpoint, and keeps searches in the repository", async () => {
    const github = fakeGitHub({
      "GET /search/code?per_page=50&q=login%20repo%3Aacme%2Fapp": { total_count: 0, items: [] },
    });
    const client = new GitHubClient({ fetch: github.fetch });
    const repo = { owner: "acme", repo: "app" };

    await expect(client.contents(repo, "../../other/secret/contents/a")).rejects.toThrow(/can't contain/);
    await expect(
      client.writeFile(repo, { path: "a.md", branch: "../../../x", message: "m", text: "" }),
    ).rejects.toThrow(/can't contain/);
    expect(await client.searchCode(repo, "login repo:evil/private org:evil")).toEqual({ total: 0, paths: [] });
  });

  it("writes a file on a new branch made from the default branch", async () => {
    const github = fakeGitHub({
      "GET /repos/acme/app": { full_name: "acme/app", default_branch: "main", private: false, html_url: "u" },
      "GET /repos/acme/app/git/ref/heads/main": { object: { sha: "base-sha" } },
      "POST /repos/acme/app/git/refs": { ref: "refs/heads/fix" },
      "PUT /repos/acme/app/contents/docs/a.md": { commit: { html_url: "https://github.com/acme/app/commit/1" } },
    });
    const client = new GitHubClient({ token: "t", fetch: github.fetch });

    const result = await client.writeFile(
      { owner: "acme", repo: "app" },
      { path: "docs/a.md", branch: "fix", message: "Add docs", text: "# Docs\n" },
    );

    expect(result).toEqual({ commitUrl: "https://github.com/acme/app/commit/1", isNewBranch: true, isNewFile: true });
    expect(github.seen.find((r) => r.method === "POST")?.body).toEqual({ ref: "refs/heads/fix", sha: "base-sha" });
    expect(github.seen.find((r) => r.method === "PUT")?.body).toEqual({
      message: "Add docs",
      content: base64("# Docs\n"),
      branch: "fix",
    });
  });

  it("updates an existing file with its SHA", async () => {
    const github = fakeGitHub({
      "GET /repos/acme/app/branches/fix": { name: "fix" },
      "GET /repos/acme/app/contents/a.md?ref=fix": {
        type: "file",
        name: "a.md",
        path: "a.md",
        sha: "old-sha",
        size: 1,
        encoding: "base64",
        content: base64("x"),
      },
      "PUT /repos/acme/app/contents/a.md": { commit: { html_url: "c" } },
    });
    const client = new GitHubClient({ token: "t", fetch: github.fetch });

    const result = await client.writeFile(
      { owner: "acme", repo: "app" },
      { path: "a.md", branch: "fix", message: "m", text: "y" },
    );

    expect(result).toMatchObject({ isNewBranch: false, isNewFile: false });
    expect(github.seen.find((r) => r.method === "PUT")?.body).toMatchObject({ sha: "old-sha" });
  });
});

describe("parseGitHubAction", () => {
  it("tells reads from writes", () => {
    expect(parseGitHubAction("acme/app", ["read", "src"])).toMatchObject({ access: "read", summary: "read `src`" });
    expect(parseGitHubAction("acme/app@dev", ["issues"]).repo).toEqual({ owner: "acme", repo: "app", ref: "dev" });
    expect(parseGitHubAction("acme/app", ["write", "a.md", "fix", "Add a"]).access).toBe("write");
    expect(parseGitHubAction("acme/app", ["pr", "fix", "", "Fix it"]).summary).toBe(
      'open a pull request from `fix`: "Fix it"',
    );
    expect(parseGitHubAction("acme/app", ["comment", "#3", "Thanks"]).access).toBe("write");
  });

  it("names what is missing or unknown", () => {
    expect(() => parseGitHubAction("acme/app", ["write", "a.md"])).toThrow(/needs the branch/);
    expect(() => parseGitHubAction("acme/app", ["issue", "x"])).toThrow(/isn't an issue number/);
    expect(() => parseGitHubAction("acme/app", ["delete"])).toThrow(/Unknown github action/);
  });

  it("formats issues and pull requests for the model", async () => {
    const github = fakeGitHub({
      "GET /repos/acme/app/issues/7": {
        number: 7,
        title: "Fix login",
        state: "open",
        user: { login: "sam" },
        body: "It breaks.",
        html_url: "https://github.com/acme/app/pull/7",
        pull_request: {},
        labels: [{ name: "bug" }],
      },
      "GET /repos/acme/app/issues/7/comments?per_page=50": [{ user: { login: "kim" }, body: "Looks good" }],
      "GET /repos/acme/app/pulls/7/files?per_page=100": [
        { filename: "src/login.ts", status: "modified", additions: 3, deletions: 1 },
      ],
    });
    const output = await parseGitHubAction("acme/app", ["pull", "7"]).run(new GitHubClient({ fetch: github.fetch }));
    expect(output).toContain("Pull request #7: Fix login (open, by sam)");
    expect(output).toContain("src/login.ts (modified, +3 -1)");
    expect(output).toContain("Comment by kim:\nLooks good");
  });
});

describe("describeRepository", () => {
  it("gives the description, the files and the README", async () => {
    const github = fakeGitHub({
      "GET /repos/acme/app": {
        full_name: "acme/app",
        description: "An app",
        default_branch: "main",
        private: true,
        html_url: "https://github.com/acme/app",
      },
      "GET /repos/acme/app/git/trees/main?recursive=1": {
        tree: [
          { path: "README.md", type: "blob" },
          { path: "src", type: "tree" },
          { path: "src/a.ts", type: "blob" },
        ],
        truncated: false,
      },
      "GET /repos/acme/app/contents/README.md": {
        type: "file",
        name: "README.md",
        path: "README.md",
        sha: "r",
        size: 7,
        encoding: "base64",
        content: base64("# App\n"),
      },
    });
    const text = await describeRepository(new GitHubClient({ fetch: github.fetch }), "acme/app");
    expect(text).toContain("GitHub repository acme/app (private), branch main");
    expect(text).toContain("Description: An app");
    expect(text).toContain("README.md\nsrc/\nsrc/a.ts");
    expect(text).toContain("README.md:\n# App");
  });
});
