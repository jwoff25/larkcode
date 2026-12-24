import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { hasErrorCode } from "./errors.js";
import { writeProjectFile } from "./project-files.js";

/** The file `writeAgentNotes` adds LarkCode's section to; Cursor, Codex and most agent tools read it. */
export const AGENT_NOTES_FILE = "AGENTS.md";

const START_MARKER = "<!-- larkcode:start -->";
const END_MARKER = "<!-- larkcode:end -->";

/**
 * How an AI coding agent (Claude Code, Cursor, ...) should behave in a project with a LarkCode session: the protocol
 * of PLAN.md section 8. The Claude Code plugin gives it to Claude at the start of each session; `larkcode init
 * --agent-notes` writes it into AGENTS.md for other tools.
 */
export const AGENT_NOTES = `## LarkCode session

This project is being built with LarkCode (the \`larkcode\` command), which delivers the code in small
chunks so the user understands every line. LarkCode's models plan the work and write each chunk; your job is to drive
the \`larkcode\` commands for the user and help them understand the code, not to write the solution yourself.

- Run \`larkcode status\` to see where the session is, what to do next, and the folder LarkCode keeps its files for
  this project in (outside the project).
- The loop: \`larkcode spec "<request>"\` → review \`spec.md\` in that folder → \`larkcode approve\` → \`larkcode plan\` →
  \`larkcode approve\` → for each chunk, read it with the user, then \`larkcode approve\`, \`larkcode reject --reason
  "<why>"\` or \`larkcode back\`. Quizzes: \`larkcode quiz\`, then \`larkcode quiz answer <answer>...\`. Manual tests: \`larkcode verify\`; the user
  tries each one, and only once they say it worked, \`larkcode verify check <n>...\`.
- Never write project code ahead of LarkCode, and never edit files in that folder other than \`conventions.md\` (and
  \`spec.md\` while it is being reviewed); use the commands.
- Only change code when the user asks you to, only in the current chunk's files, and keep it small (within the
  chunk's line budget). LarkCode reviews those edits like the user's own when they approve.
- When the user asks for a new skill for this project, write it to \`.larkcode/skills/<name>/SKILL.md\`: that is where
  LarkCode keeps the project's skills.
- When \`larkcode status\` says the chat is in explain mode, the session is strictly read-only: only read and explain
  the spec, the plan and the code. Don't edit files or run other commands; \`larkcode chat-mode code\` leaves it, when
  the user asks.
- When you explain the spec, the plan or the code, write the way LarkCode does: lead with the main point, say only
  what the files show, use short active sentences and the project's own names, define a term the first time you use
  it, and leave out what the user doesn't need.
- \`larkcode plan\` and \`larkcode approve\` can take minutes (they call models and run the project's checks); allow
  them a long timeout. Pass the user's words to commands as single, quoted arguments.
`;

/**
 * Adds or refreshes LarkCode's section in the project's AGENTS.md, between markers so a later run replaces it rather
 * than adding a second copy. Returns what happened to the file.
 */
export async function writeAgentNotes(root: string): Promise<"created" | "updated" | "unchanged"> {
  const section = `${START_MARKER}\n${AGENT_NOTES}${END_MARKER}\n`;
  const existing = await readOptional(join(root, AGENT_NOTES_FILE));
  if (existing === undefined) {
    await writeProjectFile(root, AGENT_NOTES_FILE, section);
    return "created";
  }
  const updated = withSection(existing, section);
  if (updated === existing) return "unchanged";
  await writeProjectFile(root, AGENT_NOTES_FILE, updated);
  return "updated";
}

/** `text` with the marked section replaced by `section`, or with `section` appended when there is none. */
function withSection(text: string, section: string): string {
  const start = text.indexOf(START_MARKER);
  const end = text.indexOf(END_MARKER, start);
  if (start !== -1 && end !== -1) {
    const after = text.slice(end + END_MARKER.length).replace(/^\r?\n/, "");
    return `${text.slice(0, start)}${section}${after}`;
  }
  const separator = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return `${text}${separator}${section}`;
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return undefined;
    throw err;
  }
}
