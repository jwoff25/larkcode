import { readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { ChatToolsOptions } from "./chat-tools.js";
import { errorMessage } from "./errors.js";
import { GitHubClient, githubToken } from "./github.js";
import { describeRepository } from "./github-tools.js";
import { expandPath, type PermissionContext } from "./permissions.js";

/** Most entries of an attached folder the prompt lists. */
const MAX_FOLDER_ENTRIES = 100;

/** The folders and GitHub repositories attached to a project's chat. */
export interface ChatContextSources {
  /** As saved: absolute, or starting with `~`. */
  folders: string[];
  /** `owner/repo` or `owner/repo@branch`. */
  repositories: string[];
}

/** What the user attached to the chat of `projectRoot` (and to every project's), from their permissions file. */
export async function readChatContext(projectRoot: string, tools: ChatToolsOptions): Promise<ChatContextSources> {
  const permissions = await tools.permissions.forProject(resolve(projectRoot));
  return { folders: permissions.additionalDirectories, repositories: permissions.repositories };
}

/**
 * The folders and repositories attached to the chat, described for the prompt: each folder's top-level entries,
 * and each repository's description, files and README (see `describeRepository`), so the model knows they are there
 * and what is in them before it reads with tools. Undefined when nothing is attached. Never throws for a folder or a
 * repository that can't be read: it says so instead.
 */
export async function describeChatContext(projectRoot: string, tools: ChatToolsOptions): Promise<string | undefined> {
  const { folders, repositories } = await readChatContext(projectRoot, tools);
  if (folders.length === 0 && repositories.length === 0) return undefined;
  const context: PermissionContext = { projectRoot: resolve(projectRoot), home: tools.home };
  const token = githubToken(tools.env);
  const client = new GitHubClient({
    ...(token ? { token } : {}),
    ...(tools.fetch ? { fetch: tools.fetch } : {}),
    ...(tools.signal ? { signal: tools.signal } : {}),
  });
  const parts = await Promise.all([
    ...folders.map((folder) => describeFolder(expandPath(folder, context))),
    ...repositories.map((entry) =>
      describeRepository(client, entry).catch((err: unknown) => {
        if (tools.signal?.aborted) throw err;
        return `GitHub repository ${entry}: couldn't be read (${errorMessage(err)})`;
      }),
    ),
  ]);
  return (
    "The user attached these to the chat for context. Read them with tools when they help: files in the folders " +
    'with {"tool": "read"}, and the repositories with {"tool": "github"}.\n\n' +
    parts.join("\n\n")
  );
}

async function describeFolder(path: string): Promise<string> {
  try {
    if (!(await stat(path)).isDirectory()) return `File ${path}`;
    const entries = await readdir(path, { withFileTypes: true });
    const names = entries
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .sort((a, b) => a.localeCompare(b));
    const shown = names.slice(0, MAX_FOLDER_ENTRIES);
    const more = names.length - shown.length;
    return `Folder ${path}:\n${shown.join("\n") || "(empty)"}${more > 0 ? `\n... and ${more} more` : ""}`;
  } catch (err) {
    return `Folder ${path}: couldn't be read (${errorMessage(err)})`;
  }
}

/** The user's message with the attached context after it, for the prompt. */
export function withChatContext(message: string, context: string | undefined): string {
  return context === undefined ? message : `${message}\n\n${context}`;
}
