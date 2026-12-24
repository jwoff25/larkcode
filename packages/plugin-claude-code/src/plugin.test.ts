import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

// An empty file rather than os.devNull: Git for Windows can't read \\.\nul as a config file.
const emptyGitConfig = join(mkdtempSync(join(tmpdir(), "larkcode-gitconfig-")), "gitconfig");
writeFileSync(emptyGitConfig, "");
// Where LarkCode keeps every project's state: not in the developer's own LarkCode folder.
const configDir = mkdtempSync(join(tmpdir(), "larkcode-config-"));

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(pluginRoot, "..", "..");
const cliEntry = join(
  dirname(createRequire(import.meta.url).resolve("@larkcode/cli/package.json")),
  "dist",
  "index.js",
);

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

/** Runs the built `larkcode` CLI the way a hook's shell would, with `input` on stdin. */
function larkcode(args: readonly string[], options: { cwd: string; input?: string }) {
  const result = spawnSync(process.execPath, [cliEntry, ...args], {
    cwd: options.cwd,
    input: options.input ?? "",
    encoding: "utf8",
    // Tests must not depend on the developer's git setup.
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: emptyGitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      LARKCODE_CONFIG_DIR: configDir,
    },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The parts of Claude Code's hooks.json format the plugin uses. */
const HooksFileSchema = z.object({
  hooks: z.record(
    z.string(),
    z.array(
      z.object({
        matcher: z.string().optional(),
        hooks: z.array(z.object({ type: z.literal("command"), command: z.string(), timeout: z.number() })),
      }),
    ),
  ),
});

/** The hook commands in hooks/hooks.json, by event. */
async function hookCommands(): Promise<Record<string, { matcher?: string; command: string }[]>> {
  const { hooks } = HooksFileSchema.parse(await readJson(join(pluginRoot, "hooks", "hooks.json")));
  return Object.fromEntries(
    Object.entries(hooks).map(([event, groups]) => [
      event,
      groups.flatMap((group) => group.hooks.map((hook) => ({ matcher: group.matcher, command: hook.command }))),
    ]),
  );
}

/**
 * Runs a hooks.json command as Claude Code would: `${CLAUDE_PLUGIN_ROOT}` is the plugin folder, the hook's JSON input
 * is on stdin, and `PATH` is `path` (the folders a `larkcode` is looked up in).
 */
function runHook(command: string, options: { cwd: string; input: string; path: string }) {
  const match = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)" ([a-z-]+)$/.exec(command);
  if (!match) throw new Error(`unexpected hook command: ${command}`);
  const [, script = "", event = ""] = match;
  const result = spawnSync(process.execPath, [join(pluginRoot, script), event], {
    cwd: options.cwd,
    input: options.input,
    encoding: "utf8",
    env: {
      PATH: options.path,
      GIT_CONFIG_GLOBAL: emptyGitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      LARKCODE_CONFIG_DIR: configDir,
    },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A folder holding a `larkcode` command that runs `script` (shell or batch lines), for the hook to find on PATH. */
async function binWith(script: { sh: string; cmd: string }): Promise<string> {
  const bin = await mkdtemp(join(tmpdir(), "larkcode-plugin-bin-"));
  dirs.push(bin);
  if (process.platform === "win32") {
    await writeFile(join(bin, "larkcode.cmd"), `@echo off\r\n${script.cmd}\r\n`);
  } else {
    await writeFile(join(bin, "larkcode"), `#!/bin/sh\n${script.sh}\n`);
    await chmod(join(bin, "larkcode"), 0o755);
  }
  return bin;
}

/** A `larkcode` on PATH that is the built CLI, followed by the test's own PATH (for git). */
async function pathWithCli(): Promise<string> {
  const bin = await binWith({
    sh: `exec "${process.execPath}" "${cliEntry}" "$@"`,
    cmd: `"${process.execPath}" "${cliEntry}" %*`,
  });
  return `${bin}${delimiter}${process.env.PATH ?? ""}`;
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-plugin-"));
  dirs.push(dir);
  return dir;
}

/** A Claude Code hook input for `event`, writing `file` with Write. */
function hookInput(event: string, cwd: string, file: string): string {
  return JSON.stringify({
    hook_event_name: event,
    cwd,
    tool_name: "Write",
    tool_input: { file_path: file, content: "export {};\n" },
  });
}

async function preToolUseCommand(): Promise<string> {
  const [preToolUse] = (await hookCommands()).PreToolUse ?? [];
  if (!preToolUse) throw new Error("no PreToolUse hook");
  return preToolUse.command;
}

async function commandFiles(): Promise<{ name: string; frontmatter: Record<string, string>; body: string }[]> {
  const names = (await readdir(join(pluginRoot, "commands"))).filter((name) => name.endsWith(".md")).sort();
  return await Promise.all(
    names.map(async (name) => {
      const text = await readFile(join(pluginRoot, "commands", name), "utf8");
      const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
      if (!match) throw new Error(`${name} has no frontmatter`);
      const frontmatter = Object.fromEntries(
        (match[1] ?? "").split("\n").map((line) => {
          const colon = line.indexOf(":");
          return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
        }),
      );
      return { name, frontmatter, body: match[2] ?? "" };
    }),
  );
}

describe("the plugin manifest", () => {
  it("names the plugin larkcode, at the package's version", async () => {
    const [manifest, pkg] = await Promise.all([
      readJson(join(pluginRoot, ".claude-plugin", "plugin.json")),
      readJson(join(pluginRoot, "package.json")),
    ]);

    expect(manifest).toMatchObject({ name: "larkcode", version: z.object({ version: z.string() }).parse(pkg).version });
  });

  it("is listed in the repository's marketplace, pointing at this package", async () => {
    const marketplace = await readJson(join(repoRoot, ".claude-plugin", "marketplace.json"));

    expect(marketplace).toMatchObject({
      name: "larkcode",
      plugins: [{ name: "larkcode", source: `./${relative(repoRoot, pluginRoot).split("\\").join("/")}` }],
    });
  });
});

describe("the hooks", () => {
  it("run larkcode's hook commands on session start and before every file-writing tool", async () => {
    const hooks = await hookCommands();

    expect(hooks.SessionStart).toEqual([
      { matcher: undefined, command: `node "\${CLAUDE_PLUGIN_ROOT}/hooks/larkcode-hook.mjs" session-start` },
    ]);
    expect(hooks.PreToolUse).toEqual([
      {
        matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash",
        command: `node "\${CLAUDE_PLUGIN_ROOT}/hooks/larkcode-hook.mjs" pre-tool-use`,
      },
    ]);
  });

  it("deny Claude's writes to project code before a chunk is open, end to end through the CLI", async () => {
    const project = await tempDir();
    expect(larkcode(["init"], { cwd: project }).code).toBe(0);

    const result = runHook(await preToolUseCommand(), {
      cwd: project,
      input: hookInput("PreToolUse", project, join(project, "src", "app.ts")),
      path: await pathWithCli(),
    });

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("the LarkCode session is at SPEC"),
      },
    });
  });

  it("do nothing outside a LarkCode project, whether or not larkcode is on PATH", async () => {
    const elsewhere = await tempDir();
    const hooks = await hookCommands();
    const paths = [await pathWithCli(), await tempDir()];

    for (const [event, commands] of Object.entries(hooks)) {
      for (const { command } of commands) {
        for (const path of paths) {
          const input = hookInput(event, elsewhere, join(elsewhere, "a.ts"));
          expect(runHook(command, { cwd: elsewhere, input, path })).toEqual({ code: 0, stdout: "", stderr: "" });
        }
      }
    }
  });

  it("deny writes in a LarkCode project when larkcode isn't on PATH, and say so at session start", async () => {
    const project = await tempDir();
    expect(larkcode(["init"], { cwd: project }).code).toBe(0);
    const emptyPath = await tempDir();
    const hooks = await hookCommands();

    const write = runHook(await preToolUseCommand(), {
      cwd: project,
      input: hookInput("PreToolUse", project, join(project, "src", "app.ts")),
      path: emptyPath,
    });
    const [sessionStart] = hooks.SessionStart ?? [];
    if (!sessionStart) throw new Error("no SessionStart hook");
    const start = runHook(sessionStart.command, {
      cwd: project,
      input: JSON.stringify({ hook_event_name: "SessionStart", cwd: project }),
      path: emptyPath,
    });

    expect(write.code).toBe(0);
    expect(JSON.parse(write.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("larkcode CLI isn't on the PATH"),
      },
    });
    expect(start.code).toBe(0);
    expect(JSON.parse(start.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: expect.stringContaining("larkcode CLI isn't on the PATH"),
      },
    });
  });

  it("still guard a project from an older version, with its state in .harness/ inside it", async () => {
    const project = await tempDir();
    await mkdir(join(project, ".harness"));

    const result = runHook(await preToolUseCommand(), {
      cwd: project,
      input: hookInput("PreToolUse", project, join(project, "src", "app.ts")),
      path: await tempDir(),
    });

    expect(JSON.parse(result.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });

  it("deny writes in a LarkCode project when larkcode fails, with its first error line", async () => {
    const project = await tempDir();
    expect(larkcode(["init"], { cwd: project }).code).toBe(0);
    const path = await binWith({
      sh: "echo 'larkcode: broken' >&2; exit 1",
      cmd: "echo larkcode: broken 1>&2\r\nexit /b 1",
    });

    const result = runHook(await preToolUseCommand(), {
      cwd: project,
      input: hookInput("PreToolUse", project, join(project, "src", "app.ts")),
      path,
    });

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("larkcode CLI failed (larkcode: broken)"),
      },
    });
  });
});

describe("the slash commands", () => {
  it("each have a description and may run only the larkcode command", async () => {
    const files = await commandFiles();

    expect(files.map((f) => f.name)).toEqual([
      "lc-approve.md",
      "lc-back.md",
      "lc-explain.md",
      "lc-next.md",
      "lc-plan.md",
      "lc-quiz.md",
      "lc-reexplain.md",
      "lc-reject.md",
      "lc-replan.md",
      "lc-review.md",
      "lc-spec.md",
      "lc-status.md",
      "lc-verify.md",
    ]);
    for (const { frontmatter } of files) {
      expect(frontmatter.description).toMatch(/\S/);
      expect(frontmatter["allowed-tools"]).toBe("Bash(larkcode *)");
    }
  });

  it("only name larkcode subcommands that exist", async () => {
    const help = larkcode(["--help"], { cwd: pluginRoot }).stdout;
    const known = new Set([...help.matchAll(/^ {2}([a-z][a-z-]*)\b/gm)].map((m) => m[1]));
    expect(known).toContain("approve");

    for (const { name, body } of await commandFiles()) {
      for (const [, subcommand] of body.matchAll(/`larkcode ([a-z][a-z-]*)/g)) {
        expect({ file: name, subcommand, known: known.has(subcommand) }).toEqual({
          file: name,
          subcommand,
          known: true,
        });
      }
    }
  });
});
