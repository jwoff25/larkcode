import { homedir } from "node:os";
import { languageName, loadProjectGuidance } from "@larkcode/core";
import { prepareState, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

/**
 * `larkcode skills [path]`: the instruction files (AGENTS.md, CLAUDE.md) and skills the models are given for the
 * project, the skills the current task uses, and any that were left out and why.
 */
export async function skillsCommand(args: string[], io: Io): Promise<number> {
  const root = singlePath("skills", args, io);
  await prepareState(root, io);
  const guidance = await loadProjectGuidance(root, { home: io.home ?? homedir(), env: io.env });
  if (guidance.instructions.length === 0) {
    io.out("Instructions: none. Add an AGENTS.md or CLAUDE.md to the project for the models to follow.");
  } else {
    io.out("Instructions the models follow:");
    for (const file of guidance.instructions) {
      const notes = [
        file.appliesTo ? `for ${file.appliesTo}/` : undefined,
        file.importedBy ? `imported by ${file.importedBy}` : undefined,
      ].filter((note) => note !== undefined);
      io.out(`  ${file.label}${notes.length > 0 ? `  (${notes.join(", ")})` : ""}`);
    }
  }
  if (guidance.skills.length === 0) {
    io.out("Skills: none. Add one as .larkcode/skills/<name>/SKILL.md, or ask LarkCode to write one.");
  } else {
    const active = new Set(guidance.active.map((a) => a.skill.name));
    io.out("Skills:");
    for (const skill of guidance.skills) {
      const scope = skill.scope === "builtin" ? "built-in" : skill.scope;
      io.out(`  ${skill.name}${active.has(skill.name) ? " [in use]" : ""}  (${scope}) ${skill.description}`);
    }
  }
  if (guidance.languages.length > 0) {
    io.out(`Language guides [in use]: ${guidance.languages.map(languageName).join(", ")}`);
  }
  if (guidance.problems.length > 0) {
    io.out("Left out:");
    for (const problem of guidance.problems) io.out(`  ${problem}`);
  }
  return 0;
}
