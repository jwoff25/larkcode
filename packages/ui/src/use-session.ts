import { setLanguage, t, textOf } from "@larkcode/i18n";
import type {
  ActionResult,
  BigRequestChange,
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
import {
  type ChatMode,
  type ChatTrigger,
  type CodeSelection,
  type FixPlace,
  OFFER_CHOICE_LABELS,
  type OfferChoice,
} from "@larkcode/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PendingAttachment } from "./chat/attachments.js";

/** Methods that run a session step and answer with an `ActionResult`. */
export type ActionMethod = Exclude<
  Extract<MethodName, `session.${string}`>,
  | "session.getView"
  | "session.answerQuestion"
  | "session.cancel"
  | "session.placeFix"
  | "session.changeRequest"
  | "session.saveSettings"
  | "session.checkModels"
  | "session.listModels"
  | "session.listFiles"
  | "session.readFile"
  | "session.chunkCommits"
  | "session.changedSinceApproval"
  | "session.tokenUsage"
  | "session.contextUsage"
  | "session.readAttachment"
>;

/**
 * Session methods that only read the project, for panels that fetch what they show (the code browser, the chat's
 * image thumbnails, the History tab, the model lists in Settings).
 */
export type ReadMethod =
  | "session.listFiles"
  | "session.readFile"
  | "session.chunkCommits"
  | "session.listModels"
  | "session.tokenUsage"
  | "session.contextUsage"
  | "session.readAttachment"
  | "session.changedSinceApproval";

/** Host methods that answer at once and don't change the session: settings, keys, layout files. */
export type AppRequestMethod =
  | "app.listApiKeys"
  | "app.saveApiKey"
  | "app.removeApiKey"
  | "app.exportLayout"
  | "app.importLayout"
  | "app.language"
  | "app.setLanguage"
  | "app.chatGptStatus"
  | "app.signInToChatGpt"
  | "app.cancelChatGptSignIn"
  | "app.signOutOfChatGpt"
  | "app.githubStatus"
  | "app.saveGitHubToken"
  | "app.removeGitHubToken"
  | "app.setGitHubWriteAccess"
  | "app.commandApproval"
  | "app.setCommandApproval"
  | "app.chatContext"
  | "app.attachFolder"
  | "app.attachRepository"
  | "app.detachContext";

/** A clarifying question from the planner, waiting for the user. */
export interface PendingQuestion {
  questionId: string;
  question: string;
  /** The planner's suggested answers, most likely first; empty for an open question. */
  suggestions: readonly string[];
}

/** The chat turn of the action in progress, as it streams in; it is saved to the chat when the action ends. */
export interface LiveTurn {
  trigger: ChatTrigger;
  /** The files sent with the message, shown with it until the turn is saved. */
  attachments: readonly PendingAttachment[];
  /** Progress lines, oldest first. */
  steps: LiveStep[];
  /** Reasoning streamed so far (the end of it, when long). */
  reasoning: string;
  /** When it started, for the elapsed time. */
  startedAt: number;
}

/** One progress line of the turn in progress. */
export interface LiveStep {
  text: string;
  /** The activity key that updates this line in place, if any. */
  key?: string;
  /** True once a keyed step has reported that it finished. */
  done?: boolean;
  /** True for a note: a sentence on what LarkCode found or decided, shown as text between the steps. */
  isNote?: boolean;
  /** When the line was first shown, for how long its step has been running. */
  startedAt: number;
}

/**
 * `steps` with a progress notification applied: a notification whose `key` matches an earlier line rewrites that line
 * (keeping when it started); anything else is a new line. Only the latest `limit` steps are kept, but every note:
 * the notes are the story of the turn, and there are few of them.
 */
export function withProgress(
  steps: readonly LiveStep[],
  progress: { message: string; key?: string; done?: boolean; note?: boolean },
  now: number,
  limit = PROGRESS_LIMIT,
): LiveStep[] {
  const { message, key, done, note } = progress;
  const finished = done ? { done } : {};
  const index = key === undefined ? -1 : steps.findIndex((step) => step.key === key);
  if (index !== -1) return steps.map((step, i) => (i === index ? { ...step, text: message, ...finished } : step));
  const added: LiveStep = {
    text: message,
    ...(key === undefined ? {} : { key }),
    ...finished,
    ...(note ? { isNote: true } : {}),
    startedAt: now,
  };
  const next = [...steps, added];
  let excess = next.filter((step) => !step.isNote).length - limit;
  return excess <= 0 ? next : next.filter((step) => step.isNote || excess-- <= 0);
}

/** A chat message sent while LarkCode was busy, waiting to be sent when it is free. */
export interface QueuedMessage {
  id: string;
  text: string;
  /** The chat mode when it was queued. */
  mode: ChatMode;
  /** The files to send with it. */
  attachments: readonly PendingAttachment[];
  /** The lines of code it asks about. */
  code?: CodeSelection;
  /** Set when it is a command rather than a message; `text` is what the user typed. */
  command?: ConversationCommand;
}

/** A command that changes what the models are told of the conversation. It can wait in the queue like a message. */
export type ConversationCommand = { name: "compact"; focus?: string } | { name: "clear" };

/** What a chat message carries besides its text: attached files, and the lines of code it asks about. */
export interface MessageExtras {
  attachments?: readonly PendingAttachment[];
  code?: CodeSelection;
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
  /** What the last action did, when the chat doesn't show it (opening a project, saving the layout or settings). */
  notices: string[];
  error: string | undefined;
  question: PendingQuestion | undefined;
  /** The chat turn in progress, or undefined when idle or when the action isn't shown in the chat. */
  live: LiveTurn | undefined;
  /** Messages waiting to be sent, oldest (next) first. */
  queue: QueuedMessage[];
  /**
   * True when the queue stopped after a step failed or was stopped, so queued messages wait for `resumeQueue` instead
   * of running on into a situation the user didn't expect. Never true while the queue is empty.
   */
  queuePaused: boolean;
}

/** What the UI can ask of the session. Each call reports failures in `error`, never by throwing. */
export interface SessionControls {
  /**
   * Picks a project with the host's folder picker. With a project open here, it opens in a new window unless
   * `inThisWindow`, which replaces this window's project.
   */
  chooseProject(options?: { inThisWindow?: boolean }): Promise<void>;
  openProject(path: string): Promise<void>;
  /** Runs a session step; resolves true when it succeeded. */
  run<M extends ActionMethod>(label: string, method: M, params: MethodParams<M>): Promise<boolean>;
  /** Sends a chat message, with any attached files and selected code; resolves true when it was handled. */
  chat(message: string, mode: ChatMode, extras?: MessageExtras): Promise<boolean>;
  /** Adds a message to the queue, to be sent once the session is free (in order, one at a time). */
  queueMessage(message: string, mode: ChatMode, extras?: MessageExtras): void;
  /** Compacts or clears the conversation; resolves true when it succeeded. */
  runConversationCommand(command: ConversationCommand): Promise<boolean>;
  /** Adds a conversation command to the queue; `text` is what the user typed. */
  queueConversationCommand(text: string, mode: ChatMode, command: ConversationCommand): void;
  /** Takes a message off the queue, for editing or dropping; returns it, or undefined when it already left. */
  unqueueMessage(id: string): QueuedMessage | undefined;
  /** Sends the queued messages again after a failure or Stop paused them. */
  resumeQueue(): void;
  /** Takes up the offer in the chat turn `turnId`. */
  takeOffer(turnId: string, choice: OfferChoice): Promise<boolean>;
  /** Tests each saved model with a sample prompt, as the action in progress; undefined (and the error shown) on failure. */
  checkModels(): Promise<ModelCheckView[] | undefined>;
  /**
   * Saves the project's settings, also while an action runs. Rejects on failure, for the Settings dialog to show the
   * error in place.
   */
  saveSettings(params: MethodParams<"session.saveSettings">): Promise<void>;
  /** Says where a fix that waits joins the plan, also while an action runs. */
  placeFix(fixId: string, place: FixPlace): Promise<void>;
  /** Changes a big request that waits, also while an action runs; resolves true when it was saved. */
  changeRequest(id: string, change: BigRequestChange): Promise<boolean>;
  answerQuestion(answer: string): Promise<void>;
  cancel(): Promise<void>;
  /**
   * Reads from the project without running an action (it may happen while one runs). Rejects on failure, for the
   * panel to show the error in place.
   */
  read<M extends ReadMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
  /** Calls a host method; resolves undefined (and shows the error) when it fails. */
  request<M extends AppRequestMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M> | undefined>;
  /** Calls a host method; rejects on failure, for a dialog or a form to show the error in place. */
  callHost<M extends AppRequestMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
  /** Reads the session again, for changes made outside the app (such as a hand-edited config.json). */
  refreshView(): Promise<SessionView | undefined>;
  /** Shows `message` where the last action's notices go. */
  showNotice(message: string): void;
  dismissNotices(): void;
  dismissError(): void;
}

/** How many progress lines to keep while an action runs. */
const PROGRESS_LIMIT = 50;
/** How much streamed reasoning the live turn keeps (the end of it). */
const LIVE_REASONING_LIMIT = 20_000;

/** Actions that change nothing the chat shows, so they get no live turn. */
const QUIET_METHODS: ReadonlySet<ActionMethod> = new Set([
  "session.init",
  "session.saveLayout",
  "session.checkManualTests",
  "session.setChatMode",
  "session.discardResume",
  "session.recover",
]);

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
  const [live, setLive] = useState<LiveTurn | undefined>(undefined);
  const [queue, setQueueState] = useState<QueuedMessage[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  // Read synchronously by `perform`, `cancel` and `unqueueMessage`, between renders.
  const queueRef = useRef<QueuedMessage[]>([]);
  const nextQueueId = useRef(0);
  const setQueue = useCallback((next: QueuedMessage[]) => {
    queueRef.current = next;
    setQueueState(next);
    if (next.length === 0) setQueuePaused(false);
  }, []);
  const menuCommandRef = useRef(onMenuCommand);
  menuCommandRef.current = onMenuCommand;

  useEffect(() => {
    const stops = [
      client.on("session.progress", (update) => {
        const now = Date.now();
        // Keyed updates rewrite their line, so the status line always shows the newest message.
        setProgress((lines) => [...lines, update.message].slice(-PROGRESS_LIMIT));
        setLive((turn) => turn && { ...turn, steps: withProgress(turn.steps, update, now) });
      }),
      client.on("session.reasoning", ({ delta }) =>
        setLive((turn) => turn && { ...turn, reasoning: (turn.reasoning + delta).slice(-LIVE_REASONING_LIMIT) }),
      ),
      client.on("session.updated", ({ view: updated }) => setView(updated)),
      client.on("session.question", (pending) => setQuestion(pending)),
      client.on("app.languageChanged", ({ language }) => {
        setLanguage(language);
        // The project's view has text from the main process in it, such as what comes next.
        void client.call("session.getView", {}).then(
          (fresh) => setView((shown) => shown && fresh),
          () => undefined,
        );
      }),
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
    // A window the host opened with a project (a new window, or one reopened at launch) shows it straight away.
    client.call("app.currentProject", {}).then(
      (current) => {
        if (isCurrent && current) setView((shown) => shown ?? current);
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
    async (
      label: string,
      call: () => Promise<void>,
      refreshOnError: boolean,
      trigger?: ChatTrigger,
      attachments: readonly PendingAttachment[] = [],
    ): Promise<boolean> => {
      setBusy(label);
      setProgress([]);
      setError(undefined);
      setLive(trigger && { trigger, attachments, steps: [], reasoning: "", startedAt: Date.now() });
      try {
        await call();
        return true;
      } catch (err) {
        setError(messageOf(err));
        // Don't run queued messages on after a failure: they were written expecting this step to work.
        if (queueRef.current.length > 0) setQueuePaused(true);
        if (refreshOnError) {
          await client.call("session.getView", {}).then(setView, () => undefined);
        }
        return false;
      } finally {
        setBusy(undefined);
        setQuestion(undefined);
        setLive(undefined);
      }
    },
    [client],
  );

  const showProject = useCallback(
    (opened: SessionView | null) => {
      if (!opened) return;
      setView(opened);
      setNotices([]);
      setQueue([]);
    },
    [setQueue],
  );

  /**
   * Opens a project. When it opens here (no project yet, or `inThisWindow`), opening is this window's action in
   * progress. Otherwise it opens in another window and this one carries on, so it's no action here: a step running in
   * this project keeps running.
   */
  const open = async (call: () => Promise<SessionView | null>, inThisWindow = false): Promise<void> => {
    if (!view || inThisWindow) {
      await perform(t`Opening the project`, async () => showProject(await call()), false);
      return;
    }
    setError(undefined);
    await call().catch((err: unknown) => setError(messageOf(err)));
  };

  const enqueue = (item: Omit<QueuedMessage, "id">): void => {
    nextQueueId.current += 1;
    setQueue([...queueRef.current, { id: `q${nextQueueId.current}`, ...item }]);
  };

  const controls: SessionControls = {
    chooseProject: ({ inThisWindow = false } = {}) =>
      open(() => client.call("app.chooseProject", inThisWindow ? { inThisWindow } : {}), inThisWindow),
    openProject: (path) => open(() => client.call("app.openProject", { path })),
    run: (label, method, params) =>
      perform(
        label,
        async () => {
          const result: ActionResult = await client.call(method, params);
          setView(result.view);
          // The chat shows what a chat action did, so only quiet actions (layout, settings) leave notices.
          setNotices(QUIET_METHODS.has(method) ? result.notices : []);
        },
        true,
        QUIET_METHODS.has(method) ? undefined : { type: "action", label },
      ),
    chat: (message, mode, { attachments = [], code } = {}) =>
      perform(
        mode === "plan" ? t`Planning` : mode === "explain" ? t`Explaining` : t`Thinking`,
        async () => {
          const result = await client.call("session.chat", {
            message,
            mode,
            ...(attachments.length > 0 ? { attachments: attachments.map((a) => a.source) } : {}),
            ...(code ? { code } : {}),
          });
          setView(result.view);
          setNotices([]);
        },
        true,
        { type: "message", text: message, mode, ...(code ? { code } : {}) },
        attachments,
      ),
    queueMessage: (message, mode, { attachments = [], code } = {}) =>
      enqueue({ text: message, mode, attachments, ...(code ? { code } : {}) }),
    runConversationCommand: (command) =>
      command.name === "compact"
        ? controls.run(
            t`Compacting the conversation`,
            "session.compactChat",
            command.focus === undefined ? {} : { focus: command.focus },
          )
        : controls.run(t`Clearing the conversation`, "session.clearChat", {}),
    queueConversationCommand: (text, mode, command) => enqueue({ text, mode, attachments: [], command }),
    unqueueMessage: (id) => {
      const item = queueRef.current.find((queued) => queued.id === id);
      if (item) setQueue(queueRef.current.filter((queued) => queued.id !== id));
      return item;
    },
    resumeQueue: () => setQueuePaused(false),
    takeOffer: (turnId, choice) => {
      const label = textOf(OFFER_CHOICE_LABELS[choice]);
      return perform(
        label,
        async () => {
          const result = await client.call("session.takeOffer", { turnId, choice });
          setView(result.view);
          setNotices([]);
        },
        true,
        { type: "action", label },
      );
    },
    checkModels: async () => {
      let results: ModelCheckView[] | undefined;
      await perform(
        t`Testing the models`,
        async () => {
          results = await client.call("session.checkModels", {});
        },
        false,
      );
      return results;
    },
    saveSettings: async (params) => {
      const result = await client.call("session.saveSettings", params);
      setView(result.view);
      setNotices(result.notices);
    },
    placeFix: async (fixId, place) => {
      setError(undefined);
      try {
        const { view: placed } = await client.call("session.placeFix", { fixId, place });
        setView(placed);
      } catch (err) {
        setError(messageOf(err));
      }
    },
    changeRequest: async (id, change) => {
      setError(undefined);
      try {
        const { view: changed } = await client.call("session.changeRequest", { id, change });
        setView(changed);
        return true;
      } catch (err) {
        setError(messageOf(err));
        return false;
      }
    },
    answerQuestion: async (answer) => {
      if (!question) return;
      setQuestion(undefined);
      await client.call("session.answerQuestion", { questionId: question.questionId, answer }).catch((err: unknown) => {
        setError(messageOf(err));
      });
    },
    cancel: async () => {
      // Stop means "wait": queued messages stay, paused, for the user to resume, edit or remove.
      if (queueRef.current.length > 0) setQueuePaused(true);
      await client.call("session.cancel", {}).catch((err: unknown) => setError(messageOf(err)));
    },
    read: (method, params) => client.call(method, params),
    callHost: (method, params) => client.call(method, params),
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
    dismissNotices: () => setNotices([]),
    dismissError: () => setError(undefined),
  };

  // Sends the next queued message as soon as the session is free (one per idle moment, so they run in order).
  const { chat: sendNext, runConversationCommand } = controls;
  useEffect(() => {
    if (busy !== undefined || queuePaused || !view?.harness) return;
    const [next, ...rest] = queue;
    if (!next) return;
    setQueue(rest);
    if (next.command) void runConversationCommand(next.command);
    else void sendNext(next.text, next.mode, { attachments: next.attachments, code: next.code });
  }, [busy, queuePaused, queue, view, setQueue, sendNext, runConversationCommand]);

  return [{ view, recentProjects, busy, progress, notices, error, question, live, queue, queuePaused }, controls];
}

function messageOf(err: unknown): string {
  if (err instanceof RpcCallError) return err.message;
  return err instanceof Error ? err.message : String(err);
}
