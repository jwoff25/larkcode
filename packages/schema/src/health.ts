import { type Message, msg } from "@larkcode/i18n";
import { z } from "zod";

/**
 * How a problem in LarkCode's state is fixed:
 * - `remove`: the file only caches or records something LarkCode can do without (the chat, a quiz, a prefetched
 *   chunk), so it is set aside and starts again.
 * - `drop-bad-lines`: the bad lines of `log.jsonl` are dropped and the rest kept.
 * - `back-to-decision`: the session stopped while reviewing the user's edits, so it goes back to the chunk's decision.
 * - `restore`: the session can't go on without the file, so LarkCode's state is restored from a checkpoint, or the
 *   project is set up again.
 */
export const HarnessRepairSchema = z.enum(["remove", "drop-bad-lines", "back-to-decision", "restore"]);
export type HarnessRepair = z.infer<typeof HarnessRepairSchema>;

/** One thing wrong in a project's state: the file (relative to the state folder, POSIX), what is wrong, and how it is fixed. */
export const HarnessProblemSchema = z.strictObject({
  file: z.string().min(1),
  message: z.string().min(1),
  repair: HarnessRepairSchema,
});
export type HarnessProblem = z.infer<typeof HarnessProblemSchema>;

/** The ways to recover a project whose state is broken: fix it in place, restore it, or set up again. */
export const RecoveryMethodSchema = z.enum(["repair", "restore", "reset"]);
export type RecoveryMethod = z.infer<typeof RecoveryMethodSchema>;

/** What a repair does about each kind of problem, in a sentence for the user. */
export const HARNESS_REPAIR_HINTS: Readonly<Record<HarnessRepair, Message>> = {
  remove: msg("Repair sets it aside and starts it again."),
  "drop-bad-lines": msg("Repair drops the bad lines and keeps the rest."),
  "back-to-decision": msg("Repair takes the chunk back to its decision; approve it again to review your edits."),
  restore: msg("Repair can't fix this: restore LarkCode's files from a checkpoint, or start fresh."),
};
