import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { devNull, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(pluginRoot, "..", "..");
const cliEntry = join(
  dirname(createRequire(import.meta.url).resolve("@stepwise/cli/package.json")),
  "dist",
  "index.js",
);

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

/** Runs the built `stepwise` CLI the way a hook's shell would, with `input` on stdin. */
function stepwise(args: readonly string[], options: { cwd: string; input?: string }) {
  const result = spawnSync(process.execPath, [cliEntry, ...args], {
    cwd: options.cwd,
    input: options.input ?? "",
    encoding: "utf8",
    // Tests must not depend on the developer's git setup.
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" },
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

/** A hook command's arguments after the leading `stepwise`. */
function stepwiseArgs(command: string): string[] {
  const [program, ...args] = command.split(" ");
  expect(program).toBe("stepwise");
  return args;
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
  it("run stepwise's hook commands on session start and before every file-writing tool", async () => {
    const hooks = await hookCommands();

    expect(hooks.SessionStart).toEqual([{ matcher: undefined, command: "stepwise hook session-start" }]);
    expect(hooks.PreToolUse).toEqual([
      { matcher: "Edit|Write|MultiEdit|NotebookEdit", command: "stepwise hook pre-tool-use" },
    ]);
  });

  it("deny Claude's writes to project code before a chunk is open, end to end through the CLI", async () => {
    const project = await mkdtemp(join(tmpdir(), "stepwise-plugin-"));
    dirs.push(project);
    expect(stepwise(["init"], { cwd: project }).code).toBe(0);
    const [preToolUse] = (await hookCommands()).PreToolUse ?? [];
    if (!preToolUse) throw new Error("no PreToolUse hook");

    const result = stepwise(stepwiseArgs(preToolUse.command), {
      cwd: project,
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        cwd: project,
        tool_name: "Write",
        tool_input: { file_path: join(project, "src", "app.ts"), content: "export {};\n" },
      }),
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

  it("do nothing outside a LarkCode project", async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), "stepwise-plugin-"));
    dirs.push(elsewhere);
    const hooks = await hookCommands();
    const input = (event: string) =>
      JSON.stringify({
        hook_event_name: event,
        cwd: elsewhere,
        tool_name: "Write",
        tool_input: { file_path: join(elsewhere, "a.ts"), content: "x\n" },
      });

    for (const [event, commands] of Object.entries(hooks)) {
      for (const { command } of commands) {
        expect(stepwise(stepwiseArgs(command), { cwd: elsewhere, input: input(event) })).toEqual({
          code: 0,
          stdout: "",
          stderr: "",
        });
      }
    }
  });
});

describe("the slash commands", () => {
  it("each have a description and may run only the stepwise command", async () => {
    const files = await commandFiles();

    expect(files.map((f) => f.name)).toEqual([
      "sw-approve.md",
      "sw-back.md",
      "sw-next.md",
      "sw-plan.md",
      "sw-quiz.md",
      "sw-reexplain.md",
      "sw-reject.md",
      "sw-replan.md",
      "sw-review.md",
      "sw-spec.md",
      "sw-status.md",
    ]);
    for (const { frontmatter } of files) {
      expect(frontmatter.description).toMatch(/\S/);
      expect(frontmatter["allowed-tools"]).toBe("Bash(stepwise:*)");
    }
  });

  it("only name stepwise subcommands that exist", async () => {
    const help = stepwise(["--help"], { cwd: pluginRoot }).stdout;
    const known = new Set([...help.matchAll(/^ {2}([a-z][a-z-]*)\b/gm)].map((m) => m[1]));
    expect(known).toContain("approve");

    for (const { name, body } of await commandFiles()) {
      for (const [, subcommand] of body.matchAll(/`stepwise ([a-z][a-z-]*)/g)) {
        expect({ file: name, subcommand, known: known.has(subcommand) }).toEqual({
          file: name,
          subcommand,
          known: true,
        });
      }
    }
  });
});
