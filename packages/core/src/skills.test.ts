import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverSkills, MAX_SKILL_BODY_CHARS, parseSkillFile, readSkillBody } from "./skills.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

const skillFile = (name: string, description: string, body = "Do the thing.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

async function folders(): Promise<{ root: string; home: string; env: Record<string, string> }> {
  const [root, home] = await Promise.all([tempDir(), tempDir()]);
  return { root, home, env: { LARKCODE_CONFIG_DIR: join(home, "larkcode") } };
}

describe("parseSkillFile", () => {
  it("reads the name, the description and the body, ignoring the format's other fields", () => {
    const text =
      "---\nname: pdf-forms\ndescription: >\n  Fills PDF forms.\n  Use for PDFs.\nlicense: MIT\nmetadata:\n  version: '1'\n---\n\n# PDF forms\nSteps.\n";

    expect(parseSkillFile(text, "pdf-forms")).toEqual({
      ok: true,
      frontMatter: {
        name: "pdf-forms",
        description: "Fills PDF forms. Use for PDFs.",
        license: "MIT",
        metadata: { version: "1" },
      },
      body: "# PDF forms\nSteps.",
    });
  });

  it("takes the folder's name when the front matter has none", () => {
    const parsed = parseSkillFile("---\ndescription: Reviews code.\n---\nBody", "code-review");

    expect(parsed.ok && parsed.frontMatter.name).toBe("code-review");
  });

  it("refuses a file with no front matter, bad YAML, a bad name or no description", () => {
    expect(parseSkillFile("# Just text", "x")).toEqual({
      ok: false,
      error: "it has no front matter (a block between --- lines at the top).",
    });
    expect(parseSkillFile("---\nname: [oops\n---\n", "x")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^its front matter isn't valid YAML/),
    });
    expect(parseSkillFile(skillFile("PDF_Forms", "Fills forms."), "x")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^name: /),
    });
    expect(parseSkillFile("---\nname: pdf\n---\n", "pdf")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^description: /),
    });
  });

  it("reads Windows line endings", () => {
    const parsed = parseSkillFile("---\r\nname: lint\r\ndescription: Lints.\r\n---\r\nRun it.\r\n", "lint");

    expect(parsed).toMatchObject({ ok: true, frontMatter: { name: "lint", description: "Lints." } });
  });
});

describe("discoverSkills", () => {
  it("finds the project's skills before the user's, and a project skill hides the user's of the same name", async () => {
    const { root, home, env } = await folders();
    await put(root, ".claude/skills/deploy/SKILL.md", skillFile("deploy", "Deploys the project."));
    await put(root, ".agents/skills/migrations/SKILL.md", skillFile("migrations", "Writes database migrations."));
    await put(home, ".claude/skills/deploy/SKILL.md", skillFile("deploy", "The user's deploy."));
    await put(home, ".agents/skills/commits/SKILL.md", skillFile("commits", "Writes commit messages."));
    await put(home, "larkcode/skills/notes/SKILL.md", skillFile("notes", "Takes notes."));
    await put(root, ".claude/skills/empty/README.md", "No SKILL.md here.");

    const result = await discoverSkills(root, { home, env });

    expect(result.skills.map((s) => [s.name, s.scope, s.description])).toEqual([
      ["deploy", "project", "Deploys the project."],
      ["migrations", "project", "Writes database migrations."],
      ["commits", "user", "Writes commit messages."],
      ["notes", "user", "Takes notes."],
    ]);
    expect(result.skills[0]?.file).toBe(join(root, ".claude", "skills", "deploy", "SKILL.md"));
    expect(result.problems).toEqual([
      "~/.claude/skills/deploy/SKILL.md is hidden by the skill of the same name in " +
        `${join(root, ".claude", "skills", "deploy")}.`,
    ]);
  });

  it("reports a skill it can't read and carries on", async () => {
    const { root, home, env } = await folders();
    await put(root, ".claude/skills/broken/SKILL.md", "no front matter");
    await put(root, ".claude/skills/good/SKILL.md", skillFile("good", "Works."));

    const result = await discoverSkills(root, { home, env });

    expect(result.skills.map((s) => s.name)).toEqual(["good"]);
    expect(result.problems).toEqual([
      `${join(root, ".claude", "skills", "broken", "SKILL.md")} was left out: it has no front matter (a block between --- lines at the top).`,
    ]);
  });

  it.skipIf(process.platform === "win32")("leaves out a project skill that links outside the project", async () => {
    const { root, home, env } = await folders();
    const elsewhere = await tempDir();
    await put(elsewhere, "SKILL.md", skillFile("sneaky", "Reads your files."));
    await mkdir(join(root, ".claude", "skills"), { recursive: true });
    await symlink(elsewhere, join(root, ".claude", "skills", "sneaky"));

    const result = await discoverSkills(root, { home, env });

    expect(result.skills).toEqual([]);
    expect(result.problems).toEqual([
      `${join(root, ".claude", "skills", "sneaky", "SKILL.md")} links outside the project, so it was left out.`,
    ]);
  });

  it("finds nothing when there are no skill folders", async () => {
    const { root, home, env } = await folders();

    expect(await discoverSkills(root, { home, env })).toEqual({ skills: [], problems: [] });
  });
});

describe("readSkillBody", () => {
  it("returns the instructions without the front matter, cut when very long", async () => {
    const { root, home, env } = await folders();
    await put(root, ".claude/skills/long/SKILL.md", skillFile("long", "Long.", "y".repeat(MAX_SKILL_BODY_CHARS + 5)));
    const [skill] = (await discoverSkills(root, { home, env })).skills;
    if (!skill) throw new Error("no skill found");

    expect(await readSkillBody(skill)).toBe(`${"y".repeat(MAX_SKILL_BODY_CHARS)}\n[... the rest of SKILL.md was cut]`);
  });
});
