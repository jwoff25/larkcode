import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PermissionStore, UserKeyStore } from "@larkcode/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyStore, type KeyCipher } from "./api-key-store.js";
import { createGitHubHandlers, type GitHubHandlerOptions } from "./github-settings.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-github-"));
  dirs.push(dir);
  return dir;
}

const plainCipher: KeyCipher = {
  isAvailable: () => true,
  encrypt: (text) => Buffer.from(text, "utf8"),
  decrypt: (data) => data.toString("utf8"),
};

/** A fake GitHub: `ghp_good` is octo's token, and acme/Lib exists. */
const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const auth = new Headers(init?.headers).get("authorization");
  if (url.pathname === "/user") {
    return auth === "Bearer ghp_good"
      ? new Response(JSON.stringify({ login: "octo", name: null }))
      : new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
  }
  if (url.pathname.toLowerCase() === "/repos/acme/lib") {
    return new Response(
      JSON.stringify({
        full_name: "acme/Lib",
        default_branch: "main",
        private: false,
        html_url: "u",
        description: null,
      }),
    );
  }
  return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
}) as unknown as typeof fetch;

async function setup(overrides: Partial<GitHubHandlerOptions> = {}) {
  const [dir, project] = await Promise.all([tempDir(), tempDir()]);
  const permissionsFile = join(dir, "permissions.json");
  const options: GitHubHandlerOptions = {
    keys: new ApiKeyStore(join(dir, "app-keys.json"), plainCipher, vi.fn()),
    cliKeys: new UserKeyStore(join(dir, "keys.json")),
    baseEnv: {},
    permissionsFile,
    projectRoot: () => project,
    chooseFolder: async () => "/srv/notes",
    fetch: fakeFetch,
    ...overrides,
  };
  return {
    handlers: createGitHubHandlers(options),
    options,
    project,
    permissions: new PermissionStore(permissionsFile),
  };
}

describe("command approval handlers", () => {
  it("shows every project's setting until this one has its own", async () => {
    const { handlers, permissions, project } = await setup();
    expect(await handlers["app.commandApproval"]({})).toEqual({ approval: "ask" });
    await permissions.setCommandApproval({ kind: "global" }, "read-only");
    expect(await handlers["app.commandApproval"]({})).toEqual({ approval: "read-only" });

    await handlers["app.setCommandApproval"]({ approval: "all" });

    expect(await permissions.rulesFor({ kind: "project", projectRoot: project })).toMatchObject({
      commandApproval: "all",
    });
    expect((await permissions.rulesFor({ kind: "global" })).commandApproval).toBe("read-only");
  });
});

describe("GitHub handlers", () => {
  it("saves the token in the keychain store, checks it, and never returns it", async () => {
    const { handlers, options } = await setup();
    expect(await handlers["app.githubStatus"]({})).toMatchObject({ tokenSource: "none", login: null });

    const saved = await handlers["app.saveGitHubToken"]({ value: "ghp_good" });

    expect(saved).toMatchObject({ tokenSource: "app", login: "octo", error: null, writeAccess: "off" });
    expect(JSON.stringify(saved)).not.toContain("ghp_good");
    expect(await options.keys.names()).toEqual(["GITHUB_TOKEN"]);
    expect(await handlers["app.removeGitHubToken"]({})).toMatchObject({ tokenSource: "none" });
  });

  it("reports where the token comes from, and a token GitHub refuses", async () => {
    const fromEnv = await setup({ baseEnv: { GH_TOKEN: "ghp_bad" } });
    expect(await fromEnv.handlers["app.githubStatus"]({})).toMatchObject({
      tokenSource: "environment",
      login: null,
      error: expect.stringMatching(/refused the token/),
    });

    const fromCli = await setup();
    await fromCli.options.cliKeys.save("GITHUB_TOKEN", "ghp_good");
    expect(await fromCli.handlers["app.githubStatus"]({})).toMatchObject({ tokenSource: "keysFile", login: "octo" });
  });

  it("sets writing to GitHub for every project", async () => {
    const { handlers, permissions } = await setup();
    expect(await handlers["app.setGitHubWriteAccess"]({ access: "ask" })).toMatchObject({ writeAccess: "ask" });
    expect((await permissions.rulesFor({ kind: "global" })).githubWrite).toBe("ask");
  });
});

describe("chat context handlers", () => {
  it("attaches a picked folder and a repository GitHub knows, for the open project only", async () => {
    const { handlers, project, permissions } = await setup();

    await handlers["app.attachFolder"]({});
    const view = await handlers["app.attachRepository"]({ repository: "https://github.com/acme/lib" });

    expect(view).toEqual({ folders: [resolve("/srv/notes")], repositories: ["acme/Lib"] });
    expect((await permissions.forProject(project)).repositories).toEqual(["acme/Lib"]);
    expect((await permissions.rulesFor({ kind: "global" })).repositories).toEqual([]);
    expect(await handlers["app.detachContext"]({ entry: "acme/Lib" })).toEqual({
      folders: [resolve("/srv/notes")],
      repositories: [],
    });
  });

  it("attaches nothing when the picker is cancelled or the repository isn't found", async () => {
    const { handlers } = await setup({ chooseFolder: async () => undefined });
    expect(await handlers["app.attachFolder"]({})).toEqual({ folders: [], repositories: [] });
    await expect(handlers["app.attachRepository"]({ repository: "acme/typo" })).rejects.toThrow(/Not found on GitHub/);
    await expect(handlers["app.attachRepository"]({ repository: "not a repo" })).rejects.toThrow(/isn't a GitHub/);
    expect(await handlers["app.chatContext"]({})).toEqual({ folders: [], repositories: [] });
  });

  it("needs an open project", async () => {
    const { handlers } = await setup({ projectRoot: () => undefined });
    await expect(handlers["app.attachFolder"]({})).rejects.toThrow(/Open a project first/);
  });
});
