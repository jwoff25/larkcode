import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findImports,
  loadInstructions,
  MAX_IMPORT_DEPTH,
  MAX_INSTRUCTION_FILE_CHARS,
  projectInstructionPaths,
  withoutLarkCodeSection,
} from "./instructions.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

/** A project folder and an empty home folder, with no LarkCode user folder of the developer's leaking in. */
async function folders(): Promise<{ root: string; home: string; env: Record<string, string> }> {
  const [root, home] = await Promise.all([tempDir(), tempDir()]);
  return { root, home, env: { LARKCODE_CONFIG_DIR: join(home, "larkcode") } };
}

const labels = (files: readonly { label: string }[]) => files.map((f) => f.label);

describe("projectInstructionPaths", () => {
  it("orders folders from the root down, each folder's files CLAUDE.md, .claude/CLAUDE.md, AGENTS.md, then the rules", () => {
    const paths = projectInstructionPaths([
      "api/v1/AGENTS.md",
      "src/index.ts",
      "AGENTS.md",
      ".claude/rules/testing.md",
      "api/AGENTS.md",
      ".claude/CLAUDE.md",
      "CLAUDE.md",
      "api/CLAUDE.md",
      ".harness/AGENTS.md",
      "docs/README.md",
    ]);

    expect(paths).toEqual([
      "CLAUDE.md",
      ".claude/CLAUDE.md",
      "AGENTS.md",
      "CLAUDE.local.md",
      "api/CLAUDE.md",
      "api/AGENTS.md",
      "api/v1/AGENTS.md",
      ".claude/rules/testing.md",
    ]);
  });

  it("always tries the root's CLAUDE.local.md, which git usually ignores", () => {
    expect(projectInstructionPaths([])).toEqual(["CLAUDE.local.md"]);
  });

  it("doesn't take a file that only ends with an instruction file's name", () => {
    expect(projectInstructionPaths(["MY-AGENTS.md", "docs/NOTCLAUDE.md"])).toEqual(["CLAUDE.local.md"]);
  });
});

describe("findImports", () => {
  it("finds @path imports at a line start or after a space, keeping escaped spaces", () => {
    const text = "See @AGENTS.md and @docs/style.md.\n@~/notes/me.md\nDesign: @Design\\ Docs/api.md\nmail a@b.com";

    expect(findImports(text)).toEqual(["AGENTS.md", "docs/style.md", "~/notes/me.md", "Design Docs/api.md"]);
  });

  it("skips code spans and fenced code blocks", () => {
    const text = "Not `@README.md` here.\n```\n@src/index.ts\n```\nBut @CONTRIBUTING.md";

    expect(findImports(text)).toEqual(["CONTRIBUTING.md"]);
  });
});

describe("withoutLarkCodeSection", () => {
  it("removes LarkCode's own section of AGENTS.md and keeps the rest", () => {
    const text =
      "# Agents\n<!-- larkcode:start -->\n## LarkCode session\nRun larkcode.\n<!-- larkcode:end -->\nUse tabs.\n";

    expect(withoutLarkCodeSection(text)).toBe("# Agents\nUse tabs.\n");
  });
});

describe("loadInstructions", () => {
  it("reads the user's files first, then the project's from the root down, marking nested ones", async () => {
    const { root, home, env } = await folders();
    await put(home, ".claude/CLAUDE.md", "Answer briefly.");
    await put(root, "AGENTS.md", "Use pnpm.");
    await put(root, "CLAUDE.local.md", "My sandbox is on port 4000.");
    await put(root, "api/AGENTS.md", "Handlers return Result values.");

    const result = await loadInstructions(root, ["AGENTS.md", "api/AGENTS.md"], { home, env });

    expect(result.files).toEqual([
      {
        scope: "user",
        label: "~/.claude/CLAUDE.md",
        appliesTo: undefined,
        importedBy: undefined,
        text: "Answer briefly.",
      },
      { scope: "project", label: "AGENTS.md", appliesTo: undefined, importedBy: undefined, text: "Use pnpm." },
      {
        scope: "project",
        label: "CLAUDE.local.md",
        appliesTo: undefined,
        importedBy: undefined,
        text: "My sandbox is on port 4000.",
      },
      {
        scope: "project",
        label: "api/AGENTS.md",
        appliesTo: "api",
        importedBy: undefined,
        text: "Handlers return Result values.",
      },
    ]);
    expect(result.problems).toEqual([]);
  });

  it("reads a file a CLAUDE.md imports once, after the CLAUDE.md, and not again as AGENTS.md", async () => {
    const { root, home, env } = await folders();
    await put(root, "CLAUDE.md", "@AGENTS.md\n");
    await put(root, "AGENTS.md", "Use pnpm.");
    await put(root, "docs/style.md", "Two-space indents.");
    await put(root, ".claude/CLAUDE.md", "Style: @../docs/style.md");

    const result = await loadInstructions(root, ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md"], { home, env });

    expect(result.files.map((f) => [f.label, f.importedBy, f.text])).toEqual([
      ["CLAUDE.md", undefined, "@AGENTS.md"],
      ["AGENTS.md", "CLAUDE.md", "Use pnpm."],
      [".claude/CLAUDE.md", undefined, "Style: @../docs/style.md"],
      ["docs/style.md", ".claude/CLAUDE.md", "Two-space indents."],
    ]);
  });

  it("refuses a project file's import from outside the project, so a repository can't send the user's files", async () => {
    const { root, home, env } = await folders();
    await put(home, "secrets.md", "token=abc");
    await put(root, "AGENTS.md", "Read @~/secrets.md and @../outside.md");

    const result = await loadInstructions(root, ["AGENTS.md"], { home, env });

    expect(labels(result.files)).toEqual(["AGENTS.md"]);
    expect(result.problems).toEqual([
      "AGENTS.md imports ~/secrets.md, which is outside the project, so it was left out.",
      "AGENTS.md imports ../outside.md, which doesn't exist.",
    ]);
  });

  it("lets the user's own files import from the home folder", async () => {
    const { root, home, env } = await folders();
    await put(home, ".claude/CLAUDE.md", "@~/notes/style.md");
    await put(home, "notes/style.md", "Prefer small functions.");

    const result = await loadInstructions(root, [], { home, env });

    expect(result.files.map((f) => [f.label, f.importedBy])).toEqual([
      ["~/.claude/CLAUDE.md", undefined],
      ["~/notes/style.md", "~/.claude/CLAUDE.md"],
    ]);
  });

  it(`stops following imports ${MAX_IMPORT_DEPTH} deep`, async () => {
    const { root, home, env } = await folders();
    await put(root, "AGENTS.md", "@a1.md");
    for (let i = 1; i <= MAX_IMPORT_DEPTH + 1; i++) await put(root, `a${i}.md`, `level ${i} @a${i + 1}.md`);

    const result = await loadInstructions(root, ["AGENTS.md"], { home, env });

    expect(labels(result.files)).toEqual(["AGENTS.md", "a1.md", "a2.md", "a3.md", "a4.md"]);
    expect(result.problems).toEqual([
      `a4.md imports a5.md, more than ${MAX_IMPORT_DEPTH} imports deep; it was left out.`,
    ]);
  });

  it("leaves out LarkCode's own AGENTS.md section, and a file with nothing else", async () => {
    const { root, home, env } = await folders();
    await put(root, "AGENTS.md", "<!-- larkcode:start -->\nRun larkcode status.\n<!-- larkcode:end -->\n");

    const result = await loadInstructions(root, ["AGENTS.md"], { home, env });

    expect(result.files).toEqual([]);
  });

  it("cuts a very long file and says so", async () => {
    const { root, home, env } = await folders();
    await put(root, "AGENTS.md", "x".repeat(MAX_INSTRUCTION_FILE_CHARS + 10));

    const result = await loadInstructions(root, ["AGENTS.md"], { home, env });

    expect(result.files[0]?.text).toBe(
      `${"x".repeat(MAX_INSTRUCTION_FILE_CHARS)}\n[... the rest of AGENTS.md was cut]`,
    );
    expect(result.problems).toEqual([`AGENTS.md was cut to ${MAX_INSTRUCTION_FILE_CHARS} characters.`]);
  });

  it("reads AGENTS.md from the LarkCode user folder and ~/.codex", async () => {
    const { root, home, env } = await folders();
    await put(home, ".codex/AGENTS.md", "Codex notes.");
    await put(home, "larkcode/AGENTS.md", "LarkCode notes.");

    const result = await loadInstructions(root, [], { home, env });

    expect(labels(result.files)).toEqual(["~/.codex/AGENTS.md", "~/larkcode/AGENTS.md"]);
  });
});
