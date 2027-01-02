import { t } from "@larkcode/i18n";
import type { ChatMode } from "@larkcode/schema";
import { LarkCodeError } from "./errors.js";
import type { HarnessStore } from "./store.js";

/** Refused because the chat is in explain mode, which changes nothing. */
export class ReadOnlyModeError extends LarkCodeError {
  override name = "ReadOnlyModeError";
}

/** True while the project's chat is in explain mode: nothing in the project or the session may change. */
export async function isReadOnly(store: HarnessStore): Promise<boolean> {
  return (await store.readChat()).mode === "explain";
}

/** Why `action` is refused in explain mode, and how to get out of it. */
export function readOnlyMessage(action: string): string {
  return t`Explain mode is read-only, so LarkCode won't ${action}. Switch the chat to Code or Plan mode first.`;
}

/**
 * The gate every change to the project or the session goes through: project file writes (`writeProjectFile`), moves
 * of the session (`moveTo`) and an agent's edits (`checkWrite`).
 * @throws ReadOnlyModeError while the chat is in explain mode.
 */
export async function assertNotReadOnly(store: HarnessStore, action: string): Promise<void> {
  if (await isReadOnly(store)) throw new ReadOnlyModeError(readOnlyMessage(action));
}

/** Switches the chat's mode, saved in `chat.json` so every client and the agent hook see it. */
export async function setChatMode(store: HarnessStore, mode: ChatMode): Promise<void> {
  const chat = await store.readChat();
  if (chat.mode !== mode) await store.writeChat({ ...chat, mode });
}
