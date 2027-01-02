import { readdir, readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { t } from "@larkcode/i18n";
import { type SkillFrontMatter, SkillFrontMatterSchema } from "@larkcode/schema";
import { parse as parseYaml } from "yaml";
import { BUILTIN_SKILL_FILES } from "./builtin-skills.generated.js";
import { isInside } from "./command-files.js";
import { errorMessage, hasErrorCode } from "./errors.js";
import { type InstructionScope, type InstructionsOptions, realFolder } from "./instructions.js";
import { userConfigDir } from "./user-config.js";

/** The file that makes a folder a skill. */
export const SKILL_FILE = "SKILL.md";

/**
 * Where a new skill for a project goes, relative to the project: the one place LarkCode keeps anything of its own in a
 * project, since a skill is the user's to edit, commit and share.
 */
export const PROJECT_SKILLS_DIR = ".larkcode/skills";

/** Longest skill body the models are shown in full; the rest is cut. */
export const MAX_SKILL_BODY_CHARS = 20_000;

/** Most skills listed to the models; the user's beyond it are left out. */
export const MAX_LISTED_SKILLS = 64;

/** A folder of skills: each of its subfolders with a `SKILL.md` is one skill. */
export interface SkillRoot {
  scope: InstructionScope;
  dir: string;
}

/** One Agent Skill: the user's or the project's, found on disk, or one of LarkCode's own (see `builtinSkills`). */
export type Skill = DiskSkill | BuiltinSkill;

/** A skill in one of the `skillRoots`. */
export interface DiskSkill {
  name: string;
  description: string;
  scope: InstructionScope;
  /** The skill's folder, absolute: its scripts, references and assets are in it. */
  dir: string;
  /** Its `SKILL.md`, absolute. */
  file: string;
}

/** A skill LarkCode ships with (`builtin-skills/` in the core package), carried in memory. */
export interface BuiltinSkill {
  name: string;
  description: string;
  scope: "builtin";
  /** Its instructions: `SKILL.md` without the front matter. */
  body: string;
}

/** Skills found for a project, and why any were left out. */
export interface DiscoveredSkills {
  skills: Skill[];
  /** Skills that couldn't be read or were left out, one sentence each. */
  problems: string[];
}

/** A `SKILL.md` split into its front matter and its instructions. */
export type ParsedSkillFile = { ok: true; frontMatter: SkillFrontMatter; body: string } | { ok: false; error: string };

/**
 * The folders skills are found in, highest precedence first: the project's `.larkcode/skills` (where LarkCode
 * writes new ones), `.claude/skills` (Claude Code) and `.agents/skills` (the cross-tool location), then the user's
 * `~/.claude/skills`, `~/.agents/skills` and `skills` in the LarkCode user folder.
 */
export function skillRoots(projectRoot: string, options: InstructionsOptions): SkillRoot[] {
  const { home, env } = options;
  return [
    { scope: "project", dir: join(projectRoot, ...PROJECT_SKILLS_DIR.split("/")) },
    { scope: "project", dir: join(projectRoot, ".claude", "skills") },
    { scope: "project", dir: join(projectRoot, ".agents", "skills") },
    { scope: "user", dir: join(home, ".claude", "skills") },
    { scope: "user", dir: join(home, ".agents", "skills") },
    { scope: "user", dir: join(userConfigDir(env, process.platform, home), "skills") },
  ];
}

/**
 * The skills in `skillRoots`. When two have the same name, the first found wins, so a project's skill overrides the
 * user's. A `SKILL.md` without a valid name and description is left out, and so is a project skill whose folder links
 * outside the project.
 */
export async function discoverSkills(projectRoot: string, options: DiscoverSkillsOptions): Promise<DiscoveredSkills> {
  const root = await realFolder(projectRoot);
  const skills: Skill[] = [];
  const problems: string[] = [];
  for (const skillRoot of skillRoots(root, options)) {
    for (const folder of await subfolders(skillRoot.dir)) {
      const dir = join(skillRoot.dir, folder);
      const file = join(dir, SKILL_FILE);
      const text = await readOptional(file);
      if (text === undefined) continue;
      if (skillRoot.scope === "project" && !isInside(root, await realpath(file))) {
        problems.push(t`${showPath(file, options.home)} links outside the project, so it was left out.`);
        continue;
      }
      const parsed = parseSkillFile(text, folder);
      if (!parsed.ok) {
        problems.push(t`${showPath(file, options.home)} was left out: ${parsed.error}`);
        continue;
      }
      const { name, description } = parsed.frontMatter;
      const existing = skills.find((s) => s.name === name);
      if (existing) {
        problems.push(
          t`${showPath(file, options.home)} is hidden by the skill of the same name in ${existingPlace(existing, options.home)}.`,
        );
        continue;
      }
      if (skills.length >= MAX_LISTED_SKILLS) {
        problems.push(t`${showPath(file, options.home)} was left out: only ${MAX_LISTED_SKILLS} skills are listed.`);
        continue;
      }
      skills.push({ name, description, scope: skillRoot.scope, dir, file });
    }
  }
  // Last, so the user's and the project's skills of the same name win.
  const builtin = options.builtin ? builtinSkills().filter((b) => !skills.some((s) => s.name === b.name)) : [];
  return { skills: [...skills, ...builtin], problems };
}

/** Options for `discoverSkills`. */
export interface DiscoverSkillsOptions extends InstructionsOptions {
  /** Whether to add LarkCode's built-in skills (see `builtinSkillsOn`). */
  builtin: boolean;
}

/**
 * LarkCode's built-in skills, from `builtin-skills/` in the core package.
 * @throws Error when one doesn't parse, which is a bug in LarkCode (a test parses them all).
 */
export function builtinSkills(): BuiltinSkill[] {
  return BUILTIN_SKILL_FILES.map(({ folder, skill }) => {
    const parsed = parseSkillFile(skill, folder);
    if (!parsed.ok) throw new Error(`The built-in skill ${folder} is broken: ${parsed.error}`);
    const { name, description } = parsed.frontMatter;
    return { name, description, scope: "builtin", body: parsed.body };
  });
}

/**
 * Splits a `SKILL.md` into its YAML front matter and its body. A missing `name` defaults to `folder`, as Claude Code
 * does; the description is required, since the models choose skills by it.
 */
export function parseSkillFile(text: string, folder: string): ParsedSkillFile {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { ok: false, error: t`it has no front matter (a block between --- lines at the top).` };
  let data: unknown;
  try {
    data = parseYaml(match[1] ?? "");
  } catch (err) {
    return { ok: false, error: t`its front matter isn't valid YAML: ${errorMessage(err)}` };
  }
  const fields = typeof data === "object" && data !== null ? data : {};
  const parsed = SkillFrontMatterSchema.safeParse({ name: folder, ...fields });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `${issue?.path.join(".") || t`front matter`}: ${issue?.message ?? "invalid"}.` };
  }
  return { ok: true, frontMatter: parsed.data, body: text.slice(match[0].length).trim() };
}

/** The instructions of `skill` (its `SKILL.md` without the front matter), cut at `MAX_SKILL_BODY_CHARS`. */
export async function readSkillBody(skill: Skill): Promise<string> {
  const body = skill.scope === "builtin" ? skill.body : await diskSkillBody(skill);
  return body.length > MAX_SKILL_BODY_CHARS
    ? t`${body.slice(0, MAX_SKILL_BODY_CHARS)}\n[... the rest of ${SKILL_FILE} was cut]`
    : body;
}

/** Where a skill is, for messages. */
function existingPlace(skill: Skill, home: string): string {
  return skill.scope === "builtin" ? "LarkCode" : showPath(skill.dir, home);
}

async function diskSkillBody(skill: DiskSkill): Promise<string> {
  const parsed = parseSkillFile(await readFile(skill.file, "utf8"), skill.name);
  return parsed.ok ? parsed.body : "";
}

/** `path` for messages: starting with `~` inside the home folder. */
export function showPath(path: string, home: string): string {
  return isInside(home, path) ? ["~", ...relative(home, path).split(sep)].filter(Boolean).join("/") : path;
}

async function subfolders(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return [];
    throw err;
  }
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return undefined;
    throw err;
  }
}
