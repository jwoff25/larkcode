import { resolve } from "node:path";
import {
  errorMessage,
  formatRepoRef,
  GITHUB_TOKEN_ENV,
  GitHubClient,
  githubToken,
  LarkCodeError,
  PermissionStore,
  parseRepoRef,
  type UserKeyStore,
} from "@larkcode/core";
import { t } from "@larkcode/i18n";
import type { ChatContextView, GitHubStatusView, MethodHandlers } from "@larkcode/rpc";
import type { ApiKeyStore } from "./api-key-store.js";
import { modelEnv } from "./app-settings.js";

type Env = Readonly<Record<string, string | undefined>>;

/** What the GitHub and chat-context handlers need from the window. */
export interface GitHubHandlerOptions {
  keys: ApiKeyStore;
  cliKeys: UserKeyStore;
  /** The environment the app was started from. */
  baseEnv: Env;
  /** The permissions file, where attached folders and repositories and the write setting are kept. */
  permissionsFile: string;
  /** The project open in this window, if any. */
  projectRoot: () => string | undefined;
  /** Shows the folder picker; resolves with the chosen folder, or undefined when the user cancels. */
  chooseFolder: () => Promise<string | undefined>;
  /** Makes GitHub's API requests; tests pass a fake. */
  fetch?: typeof fetch;
}

/**
 * `app.githubStatus`, `app.saveGitHubToken`, `app.removeGitHubToken` and `app.setGitHubWriteAccess`: the GitHub
 * connection, a personal access token saved like an API key (encrypted with the OS keychain, never sent to the page);
 * and `app.chatContext`, `app.attachFolder`, `app.attachRepository`, `app.detachContext`: what the open project's chat
 * has attached, and `app.commandApproval` and `app.setCommandApproval`, which commands it runs without asking, kept in the user's permissions file (never in LarkCode's state, so a project can't attach for itself).
 */
export function createGitHubHandlers(
  options: GitHubHandlerOptions,
): MethodHandlers<
  | "app.githubStatus"
  | "app.saveGitHubToken"
  | "app.removeGitHubToken"
  | "app.setGitHubWriteAccess"
  | "app.commandApproval"
  | "app.setCommandApproval"
  | "app.chatContext"
  | "app.attachFolder"
  | "app.attachRepository"
  | "app.detachContext"
> {
  const permissions = new PermissionStore(options.permissionsFile);
  const client = async (): Promise<GitHubClient> => {
    const token = githubToken(await modelEnv(options.baseEnv, options.keys, options.cliKeys));
    return new GitHubClient({ ...(token ? { token } : {}), ...(options.fetch ? { fetch: options.fetch } : {}) });
  };

  const status = async (): Promise<GitHubStatusView> => {
    const [saved, cliSaved, global, github] = await Promise.all([
      options.keys.names(),
      options.cliKeys.read(),
      permissions.rulesFor({ kind: "global" }),
      client(),
    ]);
    const tokenSource = saved.includes(GITHUB_TOKEN_ENV)
      ? "app"
      : githubToken(options.baseEnv) !== undefined
        ? "environment"
        : GITHUB_TOKEN_ENV in cliSaved
          ? "keysFile"
          : "none";
    const base = {
      tokenSource,
      canSave: options.keys.canSave(),
      writeAccess: global.githubWrite ?? "off",
      login: null,
      scopes: null,
      error: null,
    } as const;
    if (!github.hasToken) return base;
    try {
      const user = await github.user();
      return { ...base, login: user.login, scopes: user.scopes ?? null };
    } catch (err) {
      return { ...base, error: errorMessage(err) };
    }
  };

  const root = (): string => {
    const projectRoot = options.projectRoot();
    if (projectRoot === undefined) throw new LarkCodeError(t`Open a project first.`);
    return resolve(projectRoot);
  };
  const scope = () => ({ kind: "project", projectRoot: root() }) as const;
  const context = async (): Promise<ChatContextView> => {
    const own = await permissions.rulesFor(scope());
    return { folders: own.additionalDirectories, repositories: own.repositories };
  };

  return {
    "app.githubStatus": status,
    "app.saveGitHubToken": async ({ value }) => {
      await options.keys.save(GITHUB_TOKEN_ENV, value);
      return status();
    },
    "app.removeGitHubToken": async () => {
      await options.keys.remove(GITHUB_TOKEN_ENV);
      return status();
    },
    "app.setGitHubWriteAccess": async ({ access }) => {
      await permissions.setGitHubWrite({ kind: "global" }, access);
      return status();
    },
    "app.commandApproval": async () => ({
      approval: (await permissions.forProject(root())).commandApproval ?? "ask",
    }),
    "app.setCommandApproval": async ({ approval }) => {
      await permissions.setCommandApproval(scope(), approval);
      return { approval };
    },
    "app.chatContext": context,
    "app.attachFolder": async () => {
      const projectScope = scope();
      const folder = await options.chooseFolder();
      if (folder !== undefined) await permissions.add(projectScope, { directories: [resolve(folder)] });
      return context();
    },
    "app.attachRepository": async ({ repository }) => {
      const projectScope = scope();
      const ref = parseRepoRef(repository);
      // Checked first, so a typo isn't attached and every message isn't told it can't be read.
      const repo = await (await client()).repo(ref);
      const [owner = ref.owner, name = ref.repo] = repo.fullName.split("/");
      await permissions.add(projectScope, { repositories: [formatRepoRef({ ...ref, owner, repo: name })] });
      return context();
    },
    "app.detachContext": async ({ entry }) => {
      await permissions.remove(scope(), entry);
      return context();
    },
  };
}
