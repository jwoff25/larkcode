import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-github-"));
  dirs.push(dir);
  return dir;
}

/** A fake GitHub that knows one token. */
const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
  const auth = new Headers(init?.headers).get("authorization");
  return auth === "Bearer ghp_good"
    ? new Response(JSON.stringify({ login: "octo", name: null }), { headers: { "x-oauth-scopes": "repo" } })
    : new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
}) as typeof fetch;

async function cli(options: { isTerminal: boolean; env?: Record<string, string> }) {
  const [cwd, configDir] = await Promise.all([tempDir(), tempDir()]);
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    cwd,
    env: { LARKCODE_CONFIG_DIR: configDir, ...options.env },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    fetch: fakeFetch,
    ...(options.isTerminal ? { ask: async () => "" } : {}),
  };
  const file = async () => JSON.parse(await readFile(join(configDir, "permissions.json"), "utf8"));
  return { io, out, err, cwd, file };
}

describe("larkcode github", () => {
  it("says how to connect when there is no token", async () => {
    const { io, out } = await cli({ isTerminal: false });
    expect(await run(["github"], io)).toBe(0);
    expect(out[0]).toMatch(/no token/);
    expect(out.join("\n")).toContain("larkcode keys set github");
    expect(out.join("\n")).toContain("Writing to GitHub: off");
  });

  it("checks the token with GitHub and names its owner, never the token", async () => {
    const good = await cli({ isTerminal: false, env: { GITHUB_TOKEN: "ghp_good" } });
    await run(["github"], good.io);
    expect(good.out[0]).toBe("GitHub: connected as octo (token from the environment).");
    expect(good.out).toContain("Classic token scopes: repo");

    const bad = await cli({ isTerminal: false, env: { GH_TOKEN: "ghp_bad" } });
    await run(["github"], bad.io);
    expect(bad.out[0]).toMatch(/didn't work: GitHub refused the token/);
    expect(bad.out.join("\n")).not.toContain("ghp_bad");
  });

  it("turns writing on only in a terminal, but off anywhere", async () => {
    const agent = await cli({ isTerminal: false });
    expect(await run(["github", "access", "allow"], agent.io)).toBe(1);
    expect(agent.err.join("\n")).toMatch(/only turns writing on in a terminal/);
    expect(await run(["github", "access", "off"], agent.io)).toBe(0);

    const terminal = await cli({ isTerminal: true });
    expect(await run(["github", "access", "ask"], terminal.io)).toBe(0);
    expect((await terminal.file()).global.githubWrite).toBe("ask");
    expect(await run(["github", "access", "allow", "--project", "."], terminal.io)).toBe(0);
    terminal.out.length = 0;
    await run(["github"], terminal.io);
    expect(terminal.out).toContain("Writing to GitHub: allowed without asking");
  });

  it("refuses an unknown access level", async () => {
    const { io, err } = await cli({ isTerminal: true });
    expect(await run(["github", "access", "sometimes"], io)).toBe(1);
    expect(err.join("\n")).toMatch(/takes off, ask or allow/);
  });
});
