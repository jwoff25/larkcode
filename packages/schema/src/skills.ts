import { z } from "zod";

/** Most skills one task may use; the planner picks from the project's and the user's skills. */
export const MAX_ACTIVE_SKILLS = 8;

/**
 * An Agent Skill's name (agentskills.io): 1 to 64 lowercase letters, digits and hyphens, with no hyphen at either
 * end and no two in a row. It names the skill's folder.
 */
export const SkillNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, digits and single hyphens, with no hyphen at either end");
export type SkillName = z.infer<typeof SkillNameSchema>;

/**
 * The front matter of a skill's `SKILL.md` that LarkCode reads. Other fields of the format (`license`,
 * `compatibility`, `metadata`, `allowed-tools`) are allowed and ignored.
 */
export const SkillFrontMatterSchema = z.looseObject({
  name: SkillNameSchema,
  /** What the skill does and when to use it: what the models choose skills by. */
  description: z.string().trim().min(1).max(1024),
});
export type SkillFrontMatter = z.infer<typeof SkillFrontMatterSchema>;

/**
 * `.harness/skills.json`: the skills the planner chose for the current task when it wrote the High Level Design.
 * The models that design and write the task get these skills' instructions in full.
 */
export const ActiveSkillsSchema = z.strictObject({
  active: z.array(SkillNameSchema).max(MAX_ACTIVE_SKILLS),
});
export type ActiveSkills = z.infer<typeof ActiveSkillsSchema>;
