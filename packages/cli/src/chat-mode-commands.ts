import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { hasErrorCode, LarkCodeError, setChatMode } from "@larkcode/core";
import { msg, t, textOf } from "@larkcode/i18n";
import { ChatModeSchema } from "@larkcode/schema";
import { openStore, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

const DESCRIPTIONS = {
  code: msg("small changes in a few chunks, a full plan for bigger work"),
  plan: msg("every change starts with a High Level Design (HLD), then a Low Level Design (LLD) with the chunks"),
  explain: msg("read-only: LarkCode only explains, and nothing in the project changes"),
} as const;

/**
 * `larkcode chat-mode [code|plan|explain] [path]`: shows the chat's mode, or switches it. Explain mode is read-only:
 * every command that would change the project or the session is refused, and the Claude Code plugin denies edits and
 * shell commands, until the mode is switched back.
 */
export async function chatModeCommand(args: string[], io: Io): Promise<number> {
  const [first, ...rest] = args;
  const parsed = ChatModeSchema.safeParse(first);
  if (!parsed.success && first !== undefined && !(await isDirectory(resolve(io.cwd, first)))) {
    throw new LarkCodeError(t`chat-mode takes ${ChatModeSchema.options.join(", ")}, not ${JSON.stringify(first)}`);
  }
  const store = await openStore(singlePath("chat-mode", parsed.success ? rest : args, io), io);
  if (parsed.success) await setChatMode(store, parsed.data);
  const { mode } = await store.readChat();
  io.out(t`Chat mode: ${mode} (${textOf(DESCRIPTIONS[mode])}).`);
  return 0;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return false;
    throw err;
  }
}
