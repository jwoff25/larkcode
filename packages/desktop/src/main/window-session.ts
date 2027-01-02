import { realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import {
  type ChatGptAccount,
  defaultPermissionsFile,
  HarnessStore,
  hasErrorCode,
  type KeyedEndpoint,
  LarkCodeError,
  openProjectState,
  type PageRenderer,
  type UserKeyStore,
} from "@larkcode/core";
import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import type { MethodHandlers, RpcServer, SessionView } from "@larkcode/rpc";
import type { Role } from "@larkcode/schema";
import type { ApiKeyStore } from "./api-key-store.js";
import type { AppLanguageSetting } from "./app-language.js";
import { createApiKeyHandlers, createLayoutFileHandlers, type LayoutFileDialogs, modelEnv } from "./app-settings.js";
import { createChatGptHandlers } from "./chatgpt-settings.js";
import { createGitHubHandlers } from "./github-settings.js";
import type { OpenProjects } from "./open-projects.js";
import type { ReadyStep } from "./ready-notice.js";
import type { RecentProjectsStore } from "./recent-projects.js";
import { createSessionService, type SessionHandlers, type SessionService } from "./session-service.js";
import { createTerminalHost, type SpawnPty } from "./terminal-host.js";

/** What one window needs from its host. */
export interface WindowSessionOptions {
  /** The system language; shared by all windows. */
  language: Pick<AppLanguageSetting, "view" | "choose">;
  notify: RpcServer["notify"];
  /** Called when a step the user started begins. */
  onStart?: () => void;
  /** Called when a step ends with something new for the user in the project called `projectName`. */
  onReady?: (step: ReadyStep, projectName: string) => void;
  /** The environment the app was started from. */
  env: Readonly<Record<string, string | undefined>>;
  /** API keys saved in the app; shared by all windows. */
  apiKeys: ApiKeyStore;
  /** API keys saved from the command line with `larkcode keys set`; the app uses them too. */
  cliKeys: UserKeyStore;
  /** The ChatGPT sign-in, which the CLI uses too; shared by all windows. */
  chatGpt: ChatGptAccount;
  /** Opens a web page in the user's browser. */
  openExternal: (url: string) => Promise<void>;
  recents: RecentProjectsStore;
  /** The projects open in any window; shared by all windows. */
  openProjects: OpenProjects;
  /** Shows the folder picker titled `title`; resolves with the chosen folder, or undefined when the user cancels. */
  chooseFolder: (title: string) => Promise<string | undefined>;
  /** The save and open dialogs for layout files. */
  layoutDialogs: LayoutFileDialogs;
  /** Called with the window's new title when a project is opened. */
  setTitle: (title: string) => void;
  /** Brings this window to the front, when another window asks for the project open here. */
  focusWindow: () => void;
  /**
   * Opens `projectRoot` in a new window. Called when this window, which already has a project, is asked for another
   * one: each window keeps its project, so several can work at once.
   */
  openInNewWindow: (projectRoot: string) => void;
  /** Clock override for tests. */
  now?: () => Date;
  /** Replaces the configured models, for tests. */
  providerFor?: (role: Role) => ModelProvider;
  /** The file of endpoints the user allowed to receive API keys; shared with the CLI. */
  trustFile: string;
  /** The file of what the chat may read and run; shared with the CLI. Unset: the chat can't use tools. */
  permissionsFile?: string;
  /** Asks whether a project's custom endpoint may receive an API key (see `SessionServiceOptions`). */
  confirmEndpoint?: (endpoint: KeyedEndpoint) => Promise<boolean>;
  /** Starts the terminal panel's shell in a pseudo-terminal (node-pty in the app, a fake in tests). */
  spawnPty: SpawnPty;
  /** The OS, which picks the terminal's shell. */
  platform: NodeJS.Platform;
  /** Makes GitHub's API requests; tests pass a fake. Unset: the global `fetch`. */
  fetch?: typeof fetch;
  /** Screenshots web pages for the design review (see `SessionServiceOptions.renderPage`). */
  renderPage?: PageRenderer;
}

/** The handlers behind one window, and a way to stop its work when the window closes. */
export interface WindowSession {
  handlers: MethodHandlers;
  /**
   * Opens a project the host chose (a new window's, or one restored at launch), as the page's `app.openProject` does
   * but without needing it in the recent list. Null when it opened in another window instead.
   */
  open(path: string): Promise<SessionView | null>;
  dispose(): void;
  /** What the open project's action in progress is, if one is running (see `SessionService.busyWith`). */
  busyWith(): string | undefined;
  /** Cancels the open project's action in progress and waits for it to stop. */
  stop(): Promise<void>;
}

/** The app's name, as shown in window titles. */
export const APP_NAME = "LarkCode";

/**
 * One window's side of the RPC contract: `app.*` opens a project (one per window), and `session.*` goes to that
 * project's session service. Asked for another project, a window has the host open it in a new window, so each project
 * keeps working while the user starts on the next; the picker's `inThisWindow` switches this window's project instead,
 * cancelling its action in progress.
 *
 * The page may only open a folder the user picked: through the picker (`app.chooseProject`) or from the recent
 * projects list. A project already open in another window brings that window to the front rather than opening twice,
 * so two sessions never share a project's state.
 */
export function createWindowSession(options: WindowSessionOptions): WindowSession {
  const now = options.now ?? (() => new Date());
  let service: SessionService | undefined;
  let releaseProject: (() => void) | undefined;
  let projectRoot: string | undefined;
  /** The project the host is opening here, which `app.currentProject` waits for (the page may load first). */
  let hostOpening: Promise<unknown> = Promise.resolve();
  /** This window, as other windows see it in `openProjects`. */
  const self = { focus: options.focusWindow };
  const terminal = createTerminalHost({
    spawn: options.spawnPty,
    notify: options.notify,
    env: options.env,
    platform: options.platform,
  });

  const chatGpt = createChatGptHandlers({
    account: options.chatGpt,
    openExternal: options.openExternal,
    focusWindow: options.focusWindow,
  });

  const closeProject = (): void => {
    terminal.dispose();
    service?.dispose();
    service = undefined;
    projectRoot = undefined;
    releaseProject?.();
    releaseProject = undefined;
  };

  /**
   * Opens `path`; null when it opened in another window (see `createWindowSession`). With a project already here,
   * `existing` says whether the new one goes to a new window or replaces it (cancelling its action in progress).
   */
  const openProject = async (
    path: string,
    existing: "newWindow" | "replace" = "newWindow",
  ): Promise<SessionView | null> => {
    const root = resolve(path);
    await requireFolder(root);
    const real = await realpath(root);
    const owner = options.openProjects.windowOf(real);
    if (owner === self && service) return service.handlers["session.getView"]({});
    if (owner) {
      owner.focus();
      return null;
    }
    if (service && existing === "newWindow") {
      options.openInNewWindow(root);
      return null;
    }
    closeProject();
    const release = options.openProjects.claim(real, root, self);
    // Only when two windows opened the same project at the same moment; the other one won.
    if (!release) {
      options.openProjects.windowOf(real)?.focus();
      return null;
    }
    releaseProject = release;
    try {
      // Before anything reads the project: state an older version kept in it moves to its own folder.
      for (const notice of await openProjectState(root)) options.notify("session.progress", { message: notice });
    } catch (err) {
      closeProject();
      throw err;
    }
    projectRoot = root;
    service = createSessionService({
      projectRoot: root,
      notify: options.notify,
      onStart: options.onStart,
      onReady: (step) => options.onReady?.(step, basename(root) || root),
      env: () => modelEnv(options.env, options.apiKeys, options.cliKeys),
      providerFor: options.providerFor,
      trustFile: options.trustFile,
      permissionsFile: options.permissionsFile,
      confirmEndpoint: options.confirmEndpoint,
      renderPage: options.renderPage,
      terminals: () => terminal.outputs(root),
    });
    await options.recents.add(root, now());
    const view = await service.handlers["session.getView"]({});
    options.setTitle(`${view.projectName} — ${APP_NAME}`);
    return view;
  };

  const current = (): SessionHandlers => {
    if (!service) throw new LarkCodeError(t`Open a project first.`);
    return service.handlers;
  };

  /** The open project's config, for the API keys its models name; undefined without a set-up project. */
  const projectConfig = async () => {
    if (projectRoot === undefined) return undefined;
    const store = new HarnessStore(projectRoot);
    // A broken config.json opens to the recovery screen; the API keys dialog then works as if none was set up.
    return (await store.exists()) ? store.readConfig().catch(() => undefined) : undefined;
  };

  const handlers: MethodHandlers = {
    ...createApiKeyHandlers({ keys: options.apiKeys, cliKeys: options.cliKeys, baseEnv: options.env, projectConfig }),
    ...createLayoutFileHandlers(options.layoutDialogs),
    ...chatGpt.handlers,
    ...createGitHubHandlers({
      keys: options.apiKeys,
      cliKeys: options.cliKeys,
      baseEnv: options.env,
      permissionsFile: options.permissionsFile ?? defaultPermissionsFile(options.env),
      projectRoot: () => projectRoot,
      chooseFolder: () => options.chooseFolder(t`Attach a folder to the chat`),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    "app.language": async () => options.language.view(),
    "app.setLanguage": ({ setting }) => options.language.choose(setting),
    "app.listRecentProjects": () => options.recents.read(),
    "app.currentProject": async () => {
      await hostOpening;
      return service ? service.handlers["session.getView"]({}) : null;
    },
    "app.chooseProject": async ({ inThisWindow }) => {
      const folder = await options.chooseFolder(t`Open a project`);
      if (folder === undefined) return null;
      return openProject(folder, inThisWindow ? "replace" : "newWindow");
    },
    "app.openProject": async ({ path }) => {
      const recent = await options.recents.read();
      if (!recent.some((project) => project.path === resolve(path))) {
        throw new LarkCodeError(t`${APP_NAME} only opens projects you chose. Use Open Project… to pick ${path}.`);
      }
      return openProject(path);
    },
    "session.getView": async (params) => current()["session.getView"](params),
    "session.init": async (params) => current()["session.init"](params),
    "session.writeSpec": async (params) => current()["session.writeSpec"](params),
    "session.chunkCommits": async (params) => current()["session.chunkCommits"](params),
    "session.changedSinceApproval": async (params) => current()["session.changedSinceApproval"](params),
    "session.tokenUsage": async (params) => current()["session.tokenUsage"](params),
    "session.contextUsage": async (params) => current()["session.contextUsage"](params),
    "session.revertCommit": async (params) => current()["session.revertCommit"](params),
    "session.chat": async (params) => current()["session.chat"](params),
    "session.setChatMode": async (params) => current()["session.setChatMode"](params),
    "session.compactChat": async (params) => current()["session.compactChat"](params),
    "session.clearChat": async (params) => current()["session.clearChat"](params),
    "session.listFiles": async (params) => current()["session.listFiles"](params),
    "session.readFile": async (params) => current()["session.readFile"](params),
    "session.readAttachment": async (params) => current()["session.readAttachment"](params),
    "session.takeOffer": async (params) => current()["session.takeOffer"](params),
    "session.approve": async (params) => current()["session.approve"](params),
    "session.plan": async (params) => current()["session.plan"](params),
    "session.next": async (params) => current()["session.next"](params),
    "session.back": async (params) => current()["session.back"](params),
    "session.reject": async (params) => current()["session.reject"](params),
    "session.restart": async (params) => current()["session.restart"](params),
    "session.goToChunk": async (params) => current()["session.goToChunk"](params),
    "session.replan": async (params) => current()["session.replan"](params),
    "session.startQuiz": async (params) => current()["session.startQuiz"](params),
    "session.submitQuiz": async (params) => current()["session.submitQuiz"](params),
    "session.skipQuiz": async (params) => current()["session.skipQuiz"](params),
    "session.startManualTests": async (params) => current()["session.startManualTests"](params),
    "session.checkManualTests": async (params) => current()["session.checkManualTests"](params),
    "session.skipManualTests": async (params) => current()["session.skipManualTests"](params),
    "session.reexplain": async (params) => current()["session.reexplain"](params),
    "session.decideReviewItem": async (params) => current()["session.decideReviewItem"](params),
    "session.answerReviewItem": async (params) => current()["session.answerReviewItem"](params),
    "session.saveLayout": async (params) => current()["session.saveLayout"](params),
    "session.placeFix": async (params) => current()["session.placeFix"](params),
    "session.changeRequest": async (params) => current()["session.changeRequest"](params),
    "session.startNextPlan": async (params) => current()["session.startNextPlan"](params),
    "session.saveSettings": async (params) => current()["session.saveSettings"](params),
    "session.checkModels": async (params) => current()["session.checkModels"](params),
    "session.listModels": async (params) => current()["session.listModels"](params),
    "session.answerQuestion": async (params) => current()["session.answerQuestion"](params),
    "session.cancel": async (params) => current()["session.cancel"](params),
    "session.recover": async (params) => current()["session.recover"](params),
    "session.discardResume": async (params) => current()["session.discardResume"](params),
    // The terminal is the user's own shell, so explain mode (which keeps LarkCode from changing the project) leaves
    // it alone, as it leaves the user's editor alone.
    "terminal.list": async () => (projectRoot === undefined ? [] : terminal.list(projectRoot)),
    "terminal.open": async (params) => {
      if (projectRoot === undefined) throw new LarkCodeError(t`Open a project first.`);
      return terminal.open({ cwd: projectRoot, ...params });
    },
    "terminal.write": async ({ terminalId, data }) => {
      terminal.write(terminalId, data);
      return null;
    },
    "terminal.resize": async ({ terminalId, cols, rows }) => {
      terminal.resize(terminalId, { cols, rows });
      return null;
    },
    "terminal.kill": async ({ terminalId }) => {
      terminal.kill(terminalId);
      return null;
    },
  };
  return {
    handlers,
    open: (path) => {
      const opening = openProject(path);
      hostOpening = opening.catch(() => undefined);
      return opening;
    },
    dispose: () => {
      chatGpt.dispose();
      closeProject();
    },
    busyWith: () => service?.busyWith(),
    stop: async () => service?.stop(),
  };
}

/** @throws LarkCodeError unless `path` is an existing folder. */
async function requireFolder(path: string): Promise<void> {
  try {
    if ((await stat(path)).isDirectory()) return;
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) throw err;
    throw new LarkCodeError(t`${path} doesn't exist. Choose another folder.`, { cause: err });
  }
  throw new LarkCodeError(t`${path} is a file, not a folder. Choose a project folder.`);
}
