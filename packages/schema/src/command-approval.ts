import { z } from "zod";

/**
 * Which commands the chat runs without asking when no permission rule says: `ask` (only the simplest ones that read,
 * such as `cat`; the default), `read-only` (every command known to only read, such as `sed -n` and `git log`, in the
 * project and the extra folders) or `all` (any command, deleting ones too, and reading any file).
 */
export const CommandApprovalSchema = z.enum(["ask", "read-only", "all"]);
export type CommandApproval = z.infer<typeof CommandApprovalSchema>;
