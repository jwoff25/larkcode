import type {
  ActionResult,
  MenuCommand,
  MethodName,
  MethodParams,
  MethodResult,
  ModelCheckView,
  RecentProject,
  RpcClient,
  SessionView,
} from "@larkcode/rpc";
import { RpcCallError } from "@larkcode/rpc";
import { useCallback, useEffect, useRef, useState } from "react";

/** Methods that run a session step and answer with an `ActionResult`. */
export type ActionMethod = Exclude<
  Extract<MethodName, `session.${string}`>,
  "session.getView" | "session.answerQuestion" | "session.cancel" | "session.checkModels"
>;

/** Host methods that answer at once and don't change the session: settings, keys, layout files. */
export type AppRequestMethod =
  | "app.listApiKeys"
  | "app.saveApiKey"
  | "app.removeApiKey"
  | "app.exportLayout"
  | "app.importLayout";

/** A clarifying question from the planner, waiting for the user. */
export interface PendingQuestion {
  questionId: string;
  question: string;
}

/** Everything the UI shows about the connection to the session. */
export interface SessionState {
  /** Undefined until a project is open in this window. */
  view: SessionView | undefined;
  recentProjects: RecentProject[];
  /** What is running, such as "Approving", or undefined when idle. */
  busy: string | undefined;
  /** Progress lines of the action in progress (cleared when the next one starts). */
  progress: string[];
  /** What the last action did. */
  notices: string[];
  error: string | undefined;
  question: PendingQuestion | undefined;
}

/** What the UI can ask of the session. Each call reports failures in `error`, never by throwing. */
export interface SessionControls {
  chooseProject(): Promise<void>;
  openProject(path: string): Promise<void>;
  /** Runs a session step; resolves true when it succeeded. */
  run<M extends ActionMethod>(label: string, method: M, params: MethodParams<M>): Promise<boolean>;
  /** Tests each saved model with a sample prompt, as the action in progress; undefined (and the error shown) on failure. */
  checkModels(): Promise<ModelCheckView[] | undefined>;
  answerQuestion(answer: string): Promise<void>;
  cancel(): Promise<void>;
  /** Calls a host method; resolves undefined (and shows the error) when it fails. */
  request<M extends AppRequestMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M> | undefined>;
  /** Reads the session again, for changes made outside the app (such as a hand-edited config.json). */
  refreshView(): Promise<SessionView | undefined>;
  /** Shows `message` where the last action's notices go. */
  showNotice(message: string): void;
  dismissError(): void;
}

/** How many progress lines to keep while an action runs. */
const PROGRESS_LIMIT = 50;

/**
 * Connects the UI to the session through `client`: holds the latest view, runs one action at a time and collects
 * its progress, questions and notices. `onMenuCommand` receives commands from the host's menu.
 */
export function useSession(
  client: RpcClient,
  onMenuCommand: (command: MenuCommand) => void,
): [SessionState, SessionControls] {
  const [view, setView] = useState<SessionView | undefined>(undefined);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [progress, setProgress] = useState<string[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [question, setQuestion] = useState<PendingQuestion | undefined>(undefined);
  const menuCommandRef = useRef(onMenuCommand);
  menuCommandRef.current = onMenuCommand;

  useEffect(() => {
    const stops = [
      client.on("session.progress", ({ message }) =>
        setProgress((lines) => [...lines, message].slice(-PROGRESS_LIMIT)),
      ),
      client.on("session.question", (pending) => setQuestion(pending)),
      client.on("app.menuCommand", ({ command }) => menuCommandRef.current(command)),
    ];
    let isCurrent = true;
    client.call("app.listRecentProjects", {}).then(
      (projects) => {
        if (isCurrent) setRecentProjects(projects);
      },
      (err: unknown) => {
        if (isCurrent) setError(messageOf(err));
      },
    );
    return () => {
      isCurrent = false;
      for (const stop of stops) stop();
    };
  }, [client]);

  /**
   * Runs one call as the action in progress; on failure shows the error and re-reads the session. Resolves true when
   * the call succeeded.
   */
  const perform = useCallback(
    async (label: string, call: () => Promise<void>, refreshOnError: boolean): Promise<boolean> => {
      setBusy(label);
      setProgress([]);
      setError(undefined);
      try {
        await call();
        return true;
      } catch (err) {
        setError(messageOf(err));
        if (refreshOnError) {
          await client.call("session.getView", {}).then(setView, () => undefined);
        }
        return false;
      } finally {
        setBusy(undefined);
        setQuestion(undefined);
      }
    },
    [client],
  );

  const showProject = useCallback((opened: SessionView | null) => {
    if (!opened) return;
    setView(opened);
    setNotices([]);
  }, []);

  const controls: SessionControls = {
    chooseProject: async () => {
      await perform("Opening the project", async () => showProject(await client.call("app.chooseProject", {})), false);
    },
    openProject: async (path) => {
      await perform(
        "Opening the project",
        async () => showProject(await client.call("app.openProject", { path })),
        false,
      );
    },
    run: (label, method, params) =>
      perform(
        label,
        async () => {
          const result: ActionResult = await client.call(method, params);
          setView(result.view);
          setNotices(result.notices);
        },
        true,
      ),
    checkModels: async () => {
      let results: ModelCheckView[] | undefined;
      await perform(
        "Testing the models",
        async () => {
          results = await client.call("session.checkModels", {});
        },
        false,
      );
      return results;
    },
    answerQuestion: async (answer) => {
      if (!question) return;
      setQuestion(undefined);
      await client.call("session.answerQuestion", { questionId: question.questionId, answer }).catch((err: unknown) => {
        setError(messageOf(err));
      });
    },
    cancel: async () => {
      await client.call("session.cancel", {}).catch((err: unknown) => setError(messageOf(err)));
    },
    request: async (method, params) => {
      setError(undefined);
      try {
        return await client.call(method, params);
      } catch (err) {
        setError(messageOf(err));
        return undefined;
      }
    },
    refreshView: async () => {
      try {
        const fresh = await client.call("session.getView", {});
        setView(fresh);
        return fresh;
      } catch (err) {
        setError(messageOf(err));
        return undefined;
      }
    },
    showNotice: (message) => setNotices([message]),
    dismissError: () => setError(undefined),
  };

  return [{ view, recentProjects, busy, progress, notices, error, question }, controls];
}

function messageOf(err: unknown): string {
  if (err instanceof RpcCallError) return err.message;
  return err instanceof Error ? err.message : String(err);
}
