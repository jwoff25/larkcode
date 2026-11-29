import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { hasErrorCode, StepwiseError } from "@stepwise/core";
import type { ModelProvider } from "@stepwise/providers";
import type { MethodHandlers, RpcServer, SessionView } from "@stepwise/rpc";
import type { Role } from "@stepwise/schema";
import type { RecentProjectsStore } from "./recent-projects.js";
import { createSessionService, type SessionHandlers, type SessionService } from "./session-service.js";

/** What one window needs from its host. */
export interface WindowSessionOptions {
  notify: RpcServer["notify"];
  env: Readonly<Record<string, string | undefined>>;
  recents: RecentProjectsStore;
  /** Shows the folder picker; resolves with the chosen folder, or undefined when the user cancels. */
  chooseFolder: () => Promise<string | undefined>;
  /** Called with the window's new title when a project is opened. */
  setTitle: (title: string) => void;
  /** Clock override for tests. */
  now?: () => Date;
  /** Replaces the configured models, for tests. */
  providerFor?: (role: Role) => ModelProvider;
}

/** The handlers behind one window, and a way to stop its work when the window closes. */
export interface WindowSession {
  handlers: MethodHandlers;
  dispose(): void;
}

/** The app's name, as shown in window titles. */
export const APP_NAME = "LarkCode";

/**
 * One window's side of the RPC contract: `app.*` opens a project (one per window), and `session.*` goes to that
 * project's session service. Opening another project in the same window cancels the previous project's action.
 */
export function createWindowSession(options: WindowSessionOptions): WindowSession {
  const now = options.now ?? (() => new Date());
  let service: SessionService | undefined;

  const openProject = async (path: string): Promise<SessionView> => {
    const root = resolve(path);
    await requireFolder(root);
    service?.dispose();
    service = createSessionService({
      projectRoot: root,
      notify: options.notify,
      env: options.env,
      providerFor: options.providerFor,
    });
    await options.recents.add(root, now());
    const view = await service.handlers["session.getView"]({});
    options.setTitle(`${view.projectName} — ${APP_NAME}`);
    return view;
  };

  const current = (): SessionHandlers => {
    if (!service) throw new StepwiseError("Open a project first.");
    return service.handlers;
  };

  const handlers: MethodHandlers = {
    "app.listRecentProjects": () => options.recents.read(),
    "app.chooseProject": async () => {
      const folder = await options.chooseFolder();
      return folder === undefined ? null : openProject(folder);
    },
    "app.openProject": ({ path }) => openProject(path),
    "session.getView": async (params) => current()["session.getView"](params),
    "session.init": async (params) => current()["session.init"](params),
    "session.writeSpec": async (params) => current()["session.writeSpec"](params),
    "session.approve": async (params) => current()["session.approve"](params),
    "session.plan": async (params) => current()["session.plan"](params),
    "session.next": async (params) => current()["session.next"](params),
    "session.back": async (params) => current()["session.back"](params),
    "session.reject": async (params) => current()["session.reject"](params),
    "session.replan": async (params) => current()["session.replan"](params),
    "session.decideReviewItem": async (params) => current()["session.decideReviewItem"](params),
    "session.answerReviewItem": async (params) => current()["session.answerReviewItem"](params),
    "session.answerQuestion": async (params) => current()["session.answerQuestion"](params),
    "session.cancel": async (params) => current()["session.cancel"](params),
  };
  return { handlers, dispose: () => service?.dispose() };
}

/** @throws StepwiseError unless `path` is an existing folder. */
async function requireFolder(path: string): Promise<void> {
  try {
    if ((await stat(path)).isDirectory()) return;
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) throw err;
    throw new StepwiseError(`${path} doesn't exist. Choose another folder.`, { cause: err });
  }
  throw new StepwiseError(`${path} is a file, not a folder. Choose a project folder.`);
}
