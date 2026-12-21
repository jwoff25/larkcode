import { z } from "zod";

/**
 * Whether the chat may write to GitHub (files on a branch, pull requests, issues, comments) when no permission rule
 * says: `off` (never; the default), `ask` (the user approves each write) or `allow` (without asking).
 */
export const GitHubWriteAccessSchema = z.enum(["off", "ask", "allow"]);
export type GitHubWriteAccess = z.infer<typeof GitHubWriteAccessSchema>;
