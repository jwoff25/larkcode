import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-permissions-"));
  dirs.push(dir);
  return dir;
}

/** An Io in a fresh folder with its own config folder; `isTerminal` decides whether it can ask. */
async function cli(isTerminal: boolean) {
  const [cwd, configDir] = await Promise.all([tempDir(), tempDir()]);
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    cwd,
    env: { LARKCODE_CONFIG_DIR: configDir },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    ...(isTerminal ? { ask: async () => "" } : {}),
  };
  const file = async () => JSON.parse(await readFile(join(configDir, "permissions.json"), "utf8"));
  return { io, out, err, cwd, file };
}

describe("larkcode permissions", () => {
  it("adds rules and folders for this project and for every project, and lists them", async () => {
    const { io, out, cwd, file } = await cli(true);

    expect(await run(["permissions", "allow", "Bash(git log:*)"], io)).toBe(0);
    expect(await run(["permissions", "deny", "Read(~/.ssh/**)", "--global"], io)).toBe(0);
    expect(await run(["permissions", "add-dir", "../shared", "~/notes"], io)).toBe(0);
    out.length = 0;
    expect(await run(["permissions"], io)).toBe(0);

    expect((await file()).projects[resolve(cwd)]).toEqual({
      allow: ["Bash(git log:*)"],
      ask: [],
      deny: [],
      additionalDirectories: [resolve(cwd, "../shared"), "~/notes"],
      repositories: [],
    });
    expect(out).toContain("  deny: Read(~/.ssh/**)");
    expect(out).toContain("  allow: Bash(git log:*)");
  });

  it("removes a rule, and fails for one that isn't there", async () => {
    const { io, err, file } = await cli(true);
    await run(["permissions", "allow", "Bash(make:*)", "--global"], io);

    expect(await run(["permissions", "remove", "Bash(make:*)", "--global"], io)).toBe(0);
    expect(await run(["permissions", "remove", "Bash(make:*)", "--global"], io)).toBe(1);

    expect((await file()).global.allow).toEqual([]);
    expect(err).toEqual(["Bash(make:*) isn't in the rules for every project."]);
  });

  it("refuses to widen permissions without a terminal, but lets a script tighten them", async () => {
    const { io, err } = await cli(false);

    expect(await run(["permissions", "allow", "Bash"], io)).toBe(1);
    expect(await run(["permissions", "add-dir", "/"], io)).toBe(1);
    expect(await run(["permissions", "deny", "Bash(rm:*)"], io)).toBe(0);

    expect(err[0]).toContain("only lets you allow a rule in a terminal");
  });

  it("sets which commands run without asking, more of them only on a terminal", async () => {
    const terminal = await cli(true);
    expect(await run(["permissions", "commands", "read-only", "--global"], terminal.io)).toBe(0);
    expect((await terminal.file()).global.commandApproval).toBe("read-only");
    expect(await run(["permissions", "commands", "everything"], terminal.io)).toBe(1);

    const agent = await cli(false);
    expect(await run(["permissions", "commands", "all"], agent.io)).toBe(1);
    expect(await run(["permissions", "commands", "ask"], agent.io)).toBe(0);
  });

  it("rejects a rule it doesn't understand", async () => {
    const { io, err } = await cli(true);
    expect(await run(["permissions", "allow", "Write(.)"], io)).toBe(1);
    expect(err[0]).toContain("isn't a rule");
  });

  it("attaches GitHub repositories on a terminal only, and lists them", async () => {
    const terminal = await cli(true);
    expect(await run(["permissions", "add-repo", "https://github.com/acme/app.git", "acme/lib@dev"], terminal.io)).toBe(
      0,
    );
    expect((await terminal.file()).projects[resolve(terminal.cwd)].repositories).toEqual(["acme/app", "acme/lib@dev"]);
    terminal.out.length = 0;
    await run(["permissions"], terminal.io);
    expect(terminal.out).toContain("  GitHub repositories: acme/app, acme/lib@dev");

    const agent = await cli(false);
    await expect(run(["permissions", "add-repo", "acme/app"], agent.io)).resolves.toBe(1);
    expect(agent.err.join("\n")).toMatch(/only lets you attach a repository in a terminal/);
  });
});
