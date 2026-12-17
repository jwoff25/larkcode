import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { HarnessStore, hasErrorCode, type KeyedEndpoint, LarkCodeError, type UserKeyStore } from "@larkcode/core";
import type { ModelProvider } from "@larkcode/providers";
import type { MethodHandlers, RpcServer, SessionView } from "@larkcode/rpc";
import type { Role } from "@larkcode/schema";
import type { ApiKeyStore } from "./api-key-store.js";
import { createApiKeyHandlers, createLayoutFileHandlers, type LayoutFileDialogs, modelEnv } from "./app-settings.js";
import type { OpenProjects } from "./open-projects.js";
import type { RecentProjectsStore } from "./recent-projects.js";
import { createSessionService, type SessionHandlers, type SessionService } from "./session-service.js";
import { createTerminalHost, type SpawnPty } from "./terminal-host.js";

/** What one window needs from its host. */
export interface WindowSessionOptions {
  notify: RpcServer["notify"];
  /** The environment the app was started from. */
  env: Readonly<Record<string, string | undefined>>;
  /** API keys saved in the app; shared by all windows. */
  apiKeys: ApiKeyStore;
  /** API keys saved from the command line with `larkcode keys set`; the app uses them too. */
  cliKeys: UserKeyStore;
  recents: RecentProjectsStore;
  /** The projects open in any window; shared by all windows. */
  openProjects: OpenProjects;
  /** Shows the folder picker; resolves with the chosen folder, or undefined when the user cancels. */
  chooseFolder: () => Promise<string | undefined>;
  /** The save and open dialogs for layout files. */
  layoutDialogs: LayoutFileDialogs;
  /** Called with the window's new title when a project is opened. */
  setTitle: (title: string) => void;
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
}

/** The handlers behind one window, and a way to stop its work when the window closes. */
export interface WindowSession {
  handlers: MethodHandlers;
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
 * project's session service. Opening another project in the same window cancels the previous project's action.
 *
 * The page may only open a folder the user picked: through the picker (`app.chooseProject`) or from the recent
 * projects list. A project already open in another window is refused, so two sessions never share a `.harness/`.
 */
export function createWindowSession(options: WindowSessionOptions): WindowSession {
  const now = options.now ?? (() => new Date());
  let service: SessionService | undefined;
  let releaseProject: (() => void) | undefined;
  let projectRoot: string | undefined;
  const terminal = createTerminalHost({
    spawn: options.spawnPty,
    notify: options.notify,
    env: options.env,
    platform: options.platform,
  });

  const closeProject = (): void => {
    terminal.dispose();
    service?.dispose();
    service = undefined;
    projectRoot = undefined;
    releaseProject?.();
    releaseProject = undefined;
  };

  const openProject = async (path: string): Promise<SessionView> => {
    const root = resolve(path);
    await requireFolder(root);
    const release = options.openProjects.claim(await realpath(root));
    if (!release) {
      throw new LarkCodeError(`${root} is already open in another ${APP_NAME} window. Switch to that window instead.`);
    }
    closeProject();
    releaseProject = release;
    projectRoot = root;
    service = createSessionService({
      projectRoot: root,
      notify: options.notify,
      env: () => modelEnv(options.env, options.apiKeys, options.cliKeys),
      providerFor: options.providerFor,
      trustFile: options.trustFile,
      permissionsFile: options.permissionsFile,
      confirmEndpoint: options.confirmEndpoint,
    });
    await options.recents.add(root, now());
    const view = await service.handlers["session.getView"]({});
    options.setTitle(`${view.projectName} — ${APP_NAME}`);
    return view;
  };

  const current = (): SessionHandlers => {
    if (!service) throw new LarkCodeError("Open a project first.");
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
    "app.listRecentProjects": () => options.recents.read(),
    "app.chooseProject": async () => {
      const folder = await options.chooseFolder();
      return folder === undefined ? null : openProject(folder);
    },
    "app.openProject": async ({ path }) => {
      const recent = await options.recents.read();
      if (!recent.some((project) => project.path === resolve(path))) {
        throw new LarkCodeError(`${APP_NAME} only opens projects you chose. Use Open Project… to pick ${path}.`);
      }
      return openProject(path);
    },
    "session.getView": async (params) => current()["session.getView"](params),
    "session.init": async (params) => current()["session.init"](params),
    "session.writeSpec": async (params) => current()["session.writeSpec"](params),
    "session.chunkCommits": async (params) => current()["session.chunkCommits"](params),
    "session.revertCommit": async (params) => current()["session.revertCommit"](params),
    "session.chat": async (params) => current()["session.chat"](params),
    "session.setChatMode": async (params) => current()["session.setChatMode"](params),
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
    "session.saveSettings": async (params) => current()["session.saveSettings"](params),
    "session.checkModels": async (params) => current()["session.checkModels"](params),
    "session.answerQuestion": async (params) => current()["session.answerQuestion"](params),
    "session.cancel": async (params) => current()["session.cancel"](params),
    "session.recover": async (params) => current()["session.recover"](params),
    "session.discardResume": async (params) => current()["session.discardResume"](params),
    // The terminal is the user's own shell, so explain mode (which keeps LarkCode from changing the project) leaves
    // it alone, as it leaves the user's editor alone.
    "terminal.list": async () => (projectRoot === undefined ? [] : terminal.list(projectRoot)),
    "terminal.open": async (params) => {
      if (projectRoot === undefined) throw new LarkCodeError("Open a project first.");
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
    dispose: closeProject,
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
    throw new LarkCodeError(`${path} doesn't exist. Choose another folder.`, { cause: err });
  }
  throw new LarkCodeError(`${path} is a file, not a folder. Choose a project folder.`);
}
