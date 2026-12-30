import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-skills-"));
  dirs.push(dir);
  return dir;
}

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

async function project(): Promise<{ io: Io; out: string[] }> {
  const [cwd, home] = await Promise.all([tempDir(), tempDir()]);
  const out: string[] = [];
  const io: Io = {
    cwd,
    home,
    env: { PATH: process.env.PATH, LARKCODE_CONFIG_DIR: join(home, "larkcode") },
    out: (line) => out.push(line),
    err: (line) => out.push(line),
  };
  expect(await run(["init", "--mode", "learn", "--provider", "ollama"], io)).toBe(0);
  out.length = 0;
  return { io, out };
}

describe("larkcode skills", () => {
  it("lists the instruction files, the skills with the ones in use, and what was left out", async () => {
    const { io, out } = await project();
    await put(io.cwd, "AGENTS.md", "Use pnpm.");
    await put(io.cwd, "api/CLAUDE.md", "Return Results.");
    await put(io.cwd, ".claude/skills/routes/SKILL.md", "---\nname: routes\ndescription: Adds routes.\n---\nBody");
    await put(io.cwd, "main.go", "package main");
    await put(io.home ?? "", ".agents/skills/broken/SKILL.md", "no front matter");
    await new HarnessStore(io.cwd).writeActiveSkills({ active: ["routes"] });

    expect(await run(["skills"], io)).toBe(0);

    expect(out).toEqual([
      "Instructions the models follow:",
      "  AGENTS.md",
      "  api/CLAUDE.md  (for api/)",
      "Skills:",
      "  routes [in use]  (project) Adds routes.",
      expect.stringMatching(/^ {2}api-and-interface-design {2}\(built-in\) /),
      expect.stringMatching(/^ {2}code-simplification {2}\(built-in\) /),
      expect.stringMatching(/^ {2}design-system-setup {2}\(built-in\) /),
      expect.stringMatching(/^ {2}documentation-and-adrs {2}\(built-in\) /),
      expect.stringMatching(/^ {2}frontend-design {2}\(built-in\) /),
      expect.stringMatching(/^ {2}frontend-ui-engineering {2}\(built-in\) /),
      expect.stringMatching(/^ {2}security-and-hardening {2}\(built-in\) /),
      expect.stringMatching(/^ {2}svg-illustration {2}\(built-in\) /),
      expect.stringMatching(/^ {2}systematic-debugging {2}\(built-in\) /),
      expect.stringMatching(/^ {2}test-driven-development {2}\(built-in\) /),
      expect.stringMatching(/^ {2}ui-design-fundamentals {2}\(built-in\) /),
      expect.stringMatching(/^ {2}web-interface-guidelines {2}\(built-in\) /),
      "Language guides [in use]: Go",
      "Left out:",
      "  ~/.agents/skills/broken/SKILL.md was left out: it has no front matter (a block between --- lines at the top).",
    ]);
  });

  it("says how to add instructions and skills when there are none and the built-in ones are off", async () => {
    const { io, out } = await project();
    expect(await run(["config", "set", "skills.builtin", "off"], io)).toBe(0);
    out.length = 0;

    expect(await run(["skills"], io)).toBe(0);

    expect(out).toEqual([
      "Instructions: none. Add an AGENTS.md or CLAUDE.md to the project for the models to follow.",
      "Skills: none. Add one as .larkcode/skills/<name>/SKILL.md, or ask LarkCode to write one.",
    ]);
  });
});
