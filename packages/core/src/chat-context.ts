import { readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { chatFilesDir, listChatFiles, listOlderChatImages, olderChatFilesDir } from "./chat-files.js";
import type { ChatToolsOptions } from "./chat-tools.js";
import { errorMessage } from "./errors.js";
import { GitHubClient, githubToken } from "./github.js";
import { describeRepository } from "./github-tools.js";
import { expandPath, type PermissionContext } from "./permissions.js";
import { renderRunningProcesses, runningProcesses } from "./running-app.js";
import { projectStateDir } from "./state-dir.js";

/** Most entries of an attached folder the prompt lists. */
const MAX_FOLDER_ENTRIES = 100;

/** The folders and GitHub repositories attached to a project's chat. */
export interface ChatContextSources {
  /** As saved: absolute, or starting with `~`. */
  folders: string[];
  /** `owner/repo` or `owner/repo@branch`. */
  repositories: string[];
  /** True when the user lets the chat run any command without asking. */
  runsEverything: boolean;
}

/** What the user attached to the chat of `projectRoot` (and to every project's), from their permissions file. */
export async function readChatContext(projectRoot: string, tools: ChatToolsOptions): Promise<ChatContextSources> {
  const permissions = await tools.permissions.forProject(resolve(projectRoot));
  return {
    folders: permissions.additionalDirectories,
    repositories: permissions.repositories,
    runsEverything: permissions.commandApproval === "all",
  };
}

/** Said when nobody checks a command before it runs, as the tools' guide says the user approves each one. */
const RUNS_EVERYTHING_NOTE =
  "The user lets every command run without a card, deleting ones too, so nobody checks yours first: change or delete " +
  "only what they asked you to, and nothing outside the project unless they named it.";

/** Most chat files the prompt names; the newest names are no more use than a listing the model can ask for. */
const MAX_LISTED_CHAT_FILES = 50;

/** LarkCode's folder for the project, and the files the user has sent in the chat that it keeps, for the prompt. */
async function describeChatFiles(projectRoot: string): Promise<string> {
  const older = await listOlderChatImages(projectRoot);
  const names = (await listChatFiles(projectRoot)).filter((name) => !older.includes(name));
  const listed = (all: readonly string[]) => {
    const more = all.length - MAX_LISTED_CHAT_FILES;
    return `${all.slice(0, MAX_LISTED_CHAT_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  };
  return [
    `LarkCode's folder for this project: ${projectStateDir(projectRoot)}`,
    names.length === 0
      ? `Files the user has sent, in ${chatFilesDir(projectRoot)}: none yet`
      : `Files the user has sent, in ${chatFilesDir(projectRoot)}: ${listed(names)}`,
    ...(older.length === 0
      ? []
      : [
          `Pictures they sent to an older version, in ${olderChatFilesDir(projectRoot)}, named by a hash (read one to ` +
            `see what it shows): ${listed(older)}`,
        ]),
  ].join("\n");
}

/**
 * The files the user has sent in the chat (see `chatFilesDir`), what runs from the project now, and the folders and repositories attached to it,
 * described for the prompt: each folder's top-level entries, and each repository's description, files and README (see
 * `describeRepository`), so the model knows they are there and what is in them before it reads with tools. Never throws
 * for a folder or a repository that can't be read: it says so instead.
 */
export async function describeChatContext(projectRoot: string, tools: ChatToolsOptions): Promise<string> {
  const { folders, repositories, runsEverything } = await readChatContext(projectRoot, tools);
  const [chatFiles, running] = await Promise.all([
    describeChatFiles(projectRoot),
    runningProcesses(projectRoot, tools),
  ]);
  const app = renderRunningProcesses(running);
  const unasked = runsEverything && !tools.isLookOnly ? RUNS_EVERYTHING_NOTE : undefined;
  const local = [chatFiles, app, unasked].filter((part) => part !== undefined).join("\n\n");
  if (folders.length === 0 && repositories.length === 0) return local;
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
    `${local}\n\n` +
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
