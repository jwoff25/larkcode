import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  AGENT_NOTES,
  checkWrite,
  errorMessage,
  findHarnessRoot,
  HarnessStore,
  hasErrorCode,
  isReadOnly,
  LarkCodeError,
  type ProposedWrite,
  readOnlyMessage,
} from "@larkcode/core";
import { z } from "zod";
import type { Io } from "./io.js";
import { statusLines } from "./session-commands.js";

/** The fields LarkCode reads from a Claude Code hook's input; Claude Code sends more, which are ignored. */
const PreToolUseInputSchema = z.looseObject({
  hook_event_name: z.literal("PreToolUse"),
  cwd: z.string(),
  tool_name: z.string(),
  tool_input: z.unknown(),
});
const SessionStartInputSchema = z.looseObject({
  hook_event_name: z.literal("SessionStart"),
  cwd: z.string(),
});

const EditSchema = z.looseObject({
  old_string: z.string(),
  new_string: z.string(),
  replace_all: z.boolean().optional(),
});
type Edit = z.infer<typeof EditSchema>;

/** The tool inputs of Claude Code's file-writing tools, by tool name. */
const WriteToolInputSchemas = {
  Write: z.looseObject({ file_path: z.string(), content: z.string() }),
  Edit: EditSchema.extend({ file_path: z.string() }),
  MultiEdit: z.looseObject({ file_path: z.string(), edits: z.array(EditSchema) }),
  NotebookEdit: z.looseObject({ notebook_path: z.string() }),
};

const HOOK_EVENTS = ["pre-tool-use", "session-start"] as const;

/**
 * `larkcode hook <pre-tool-use|session-start>`: the Claude Code plugin's hooks. Reads the hook's JSON input on stdin
 * and answers in Claude Code's hook output format. Outside a LarkCode project both print nothing, so the plugin is
 * harmless elsewhere.
 */
export async function hookCommand(args: string[], io: Io): Promise<number> {
  const [event, ...rest] = args;
  if (rest.length > 0 || !HOOK_EVENTS.some((e) => e === event)) {
    throw new LarkCodeError(`hook takes one event: ${HOOK_EVENTS.join(" or ")}`);
  }
  if (!io.readStdin) throw new LarkCodeError("hook reads its input from stdin, but there is none");
  const input = parseInput(await io.readStdin());
  return event === "pre-tool-use"
    ? await preToolUse(parseWith(PreToolUseInputSchema, input, "PreToolUse hook input"), io)
    : await sessionStart(parseWith(SessionStartInputSchema, input, "SessionStart hook input"), io);
}

/**
 * Denies a write the LarkCode session doesn't allow (see `checkWrite`), and a shell command in explain mode, and
 * stays silent otherwise, leaving the decision to Claude Code's own permissions. Claude Code lets a tool call through when its hook fails, so inside a
 * LarkCode project any failure (a tool input LarkCode doesn't understand, state it can't read, a bug) denies the
 * write with the reason instead. Outside a project, a tool input it doesn't understand is none of its business.
 */
async function preToolUse(input: z.infer<typeof PreToolUseInputSchema>, io: Io): Promise<number> {
  if (SHELL_TOOLS.has(input.tool_name)) return await shellDecision(input.cwd, input.tool_input, io);
  let write: ProposedWrite | undefined;
  try {
    write = await proposedWrite(input.tool_name, input.tool_input, input.cwd);
  } catch (err) {
    const root = await findHarnessRoot(input.cwd);
    if (root) denyWrite(io, `LarkCode couldn't check this write: ${errorMessage(err)}`);
    return 0;
  }
  if (!write) return 0;
  const root = await findHarnessRoot(dirname(write.path));
  if (!root) return 0;
  let reason: string | undefined;
  try {
    const decision = await checkWrite(root, write);
    if (!decision.allowed) reason = decision.reason;
  } catch (err) {
    reason = `LarkCode couldn't check this write: ${errorMessage(err)}`;
  }
  if (reason !== undefined) denyWrite(io, reason);
  return 0;
}

/** Tools that run shell commands, which could change anything: denied in explain mode. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash"]);

/**
 * The shell commands explain mode still allows, matched against the whole command so nothing can be chained on:
 * reading the session's status and switching the chat's mode (the way out of explain mode).
 */
const READ_ONLY_COMMANDS = /^larkcode (status( --json)?|chat-mode( (code|plan|explain))?)$/;

/**
 * In explain mode a shell command could change the project behind LarkCode's back, so it is denied (except
 * `READ_ONLY_COMMANDS`); otherwise it is none of LarkCode's business. Any failure inside a project denies it too, as
 * with writes.
 */
async function shellDecision(cwd: string, toolInput: unknown, io: Io): Promise<number> {
  const root = await findHarnessRoot(cwd);
  if (!root) return 0;
  const command = z.looseObject({ command: z.string() }).safeParse(toolInput);
  if (command.success && READ_ONLY_COMMANDS.test(command.data.command.trim())) return 0;
  try {
    if (await isReadOnly(new HarnessStore(root))) denyWrite(io, readOnlyMessage("run shell commands"));
  } catch (err) {
    denyWrite(io, `LarkCode couldn't check this command: ${errorMessage(err)}`);
  }
  return 0;
}

function denyWrite(io: Io, reason: string): void {
  const output = {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  };
  io.out(JSON.stringify(output));
}

/** Gives Claude LarkCode's protocol and where the session is, when the session starts in a LarkCode project. */
async function sessionStart(input: z.infer<typeof SessionStartInputSchema>, io: Io): Promise<number> {
  const root = await findHarnessRoot(input.cwd);
  if (!root) return 0;
  const status = await statusLines(new HarnessStore(root));
  const additionalContext = `${AGENT_NOTES}\nThe LarkCode project is ${root}. Where its session is now:\n${status.join("\n")}\n`;
  io.out(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }));
  return 0;
}

function parseInput(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new LarkCodeError(`hook input isn't JSON: ${errorMessage(err)}`, { cause: err });
  }
}

/**
 * The write a Claude Code tool call would make, or undefined for a tool that doesn't write files. Edits are applied
 * to the file as it is now; when that isn't possible (the text to replace isn't there), the content is left unknown
 * and the tool's own error will stop the edit.
 */
export async function proposedWrite(
  toolName: string,
  toolInput: unknown,
  cwd: string,
): Promise<ProposedWrite | undefined> {
  switch (toolName) {
    case "Write": {
      const input = parseWith(WriteToolInputSchemas.Write, toolInput, "Write tool input");
      return { path: resolve(cwd, input.file_path), content: input.content };
    }
    case "Edit": {
      const input = parseWith(WriteToolInputSchemas.Edit, toolInput, "Edit tool input");
      return await editedFile(resolve(cwd, input.file_path), [input]);
    }
    case "MultiEdit": {
      const input = parseWith(WriteToolInputSchemas.MultiEdit, toolInput, "MultiEdit tool input");
      return await editedFile(resolve(cwd, input.file_path), input.edits);
    }
    case "NotebookEdit": {
      const input = parseWith(WriteToolInputSchemas.NotebookEdit, toolInput, "NotebookEdit tool input");
      return { path: resolve(cwd, input.notebook_path) };
    }
    default:
      return undefined;
  }
}

/** `value` parsed by `schema`; a mismatch means Claude Code sent something LarkCode doesn't know, so say what. */
function parseWith<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new LarkCodeError(`Unexpected ${what}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

async function editedFile(path: string, edits: readonly Edit[]): Promise<ProposedWrite> {
  const original = await readOptional(path);
  const content = applyEdits(original, edits);
  return content === undefined ? { path } : { path, content };
}

/**
 * `original` with each edit applied in order, as Claude Code's Edit tool does: the first occurrence, or every one with
 * `replace_all`. An empty `old_string` on a missing file creates it. Undefined when an edit can't apply.
 */
export function applyEdits(original: string | undefined, edits: readonly Edit[]): string | undefined {
  let text = original;
  for (const edit of edits) {
    if (text === undefined) {
      if (edit.old_string !== "") return undefined;
      text = edit.new_string;
      continue;
    }
    const at = edit.old_string === "" ? -1 : text.indexOf(edit.old_string);
    if (at === -1) return undefined;
    text = edit.replace_all
      ? text.split(edit.old_string).join(edit.new_string)
      : text.slice(0, at) + edit.new_string + text.slice(at + edit.old_string.length);
  }
  return text;
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return undefined;
    throw err;
  }
}
