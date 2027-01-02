import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  type Activity,
  type AlwaysAllow,
  addApprovedRequests,
  addPlannedFixes,
  answerReviewItem,
  apiKeyEnvNames,
  approve,
  back,
  bigRequests,
  CHAT_IDLE_PHASES,
  type ChatToolsOptions,
  ChatTurnBuilder,
  type ChunkCommit,
  canPrefetchNextChunk,
  changeBigRequest,
  changedSinceApproval,
  chatCheckpointer,
  checkManualTests,
  checkModels,
  compactConversation,
  type DraftBigRequestOptions,
  decideReviewItem,
  describeRequest,
  displayPath,
  draftBigRequest,
  EndpointTrustStore,
  endpointTrust,
  explainMessage,
  type FixRequest,
  fixChunk,
  foldRequests,
  formatTokens,
  forwardToChunk,
  GitHelper,
  gitignoreMessage,
  goToChunk,
  guidedProviders,
  HarnessStore,
  hasApprovedRequests,
  hasProviderKey,
  initHarness,
  isPrefetchUsable,
  isReadOnly,
  isSmallSize,
  type KeyedEndpoint,
  LarkCodeError,
  type LoadedAttachments,
  listBrowsableFiles,
  listChunkCommits,
  listModels,
  loadChatAttachments,
  loggingCalls,
  type ModelCheckResult,
  modelCheckTargets,
  type NewBigRequest,
  NO_ATTACHMENTS,
  narrate,
  nextChunk,
  nextToDraft,
  openChatOffers,
  type PageRenderer,
  type PermissionAnswer,
  type PermissionQuestion,
  PermissionStore,
  PhaseError,
  type PrefetchBase,
  placeFix,
  planQueuedFix,
  planSession,
  prefetchNextChunk,
  providerForRole,
  providerKeyName,
  queueFix,
  ReadOnlyModeError,
  type RestartResult,
  type RestartTarget,
  ResumeJournal,
  type RunningAppOptions,
  readBrowsableFile,
  readChatImage,
  readContextUsage,
  readOnlyMessage,
  readTokenUsage,
  readyFixes,
  recordChatTurn,
  recoverHarness,
  redoSmallChange,
  reexplainChunk,
  reject,
  reopenChatOffer,
  replan,
  resolveSuggestedAnswer,
  restartNotice,
  restartSession,
  revertChunkCommit,
  runningProcesses,
  type SessionMove,
  type SmallChangeRequest,
  saveBigRequest,
  saveChatAttachments,
  saveLayout,
  saveSettings,
  setChatMode,
  skipManualTests,
  skipQuiz,
  smallChangeOf,
  startManualTests,
  startNewTask,
  startQuiz,
  startSmallChange,
  startSplitChange,
  submitQuiz,
  type TriageResult,
  takeChatOffer,
  triageMessage,
  waitingFixes,
  withActivity,
  withAttachments,
  withCodeSelection,
  withdrawFix,
  withModelWindows,
  withoutCliGuidance,
  writeSpec,
} from "@larkcode/core";
import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import type {
  ActionResult,
  BigRequestChange,
  ChunkCommitView,
  MethodHandlers,
  MethodName,
  ModelCheckView,
  RpcServer,
} from "@larkcode/rpc";
import {
  assertNever,
  type ChatAttachment,
  type ChatMode,
  type ChatTrigger,
  type Config,
  chunkName,
  DEFAULT_SETUP_MODELS,
  type FixPlace,
  FixPlaceSchema,
  isJustInTime,
  MODE_LABELS,
  modelsForProvider,
  OFFER_CHOICE_LABELS,
  type OfferChoice,
  type PlanChunk,
  providerRegions,
  type Role,
} from "@larkcode/schema";
import { BackgroundOutput, type OutputEvent } from "./background-output.js";
import { describeProgress, isWarningEvent, type ProgressEvent } from "./progress-messages.js";
import type { ReadyStep } from "./ready-notice.js";
import { readSessionView } from "./session-view.js";

/** The `session.*` methods of the RPC contract. */
export type SessionMethod = Extract<MethodName, `session.${string}`>;
export type SessionHandlers = MethodHandlers<SessionMethod>;

/** Options for `createSessionService`. */
export interface SessionServiceOptions {
  projectRoot: string;
  /** Sends progress and questions to the client. */
  notify: RpcServer["notify"];
  /** Called when an action the user started begins. */
  onStart?: () => void;
  /** Called when an action ends with something new for the user: an HLD, LLD or chunk to review, a quiz or manual tests. */
  onReady?: (step: ReadyStep) => void;
  /**
   * The environment, read afresh for each action (keys saved in the app join it): API keys are read from it, and
   * check commands run with it (credentials removed).
   */
  env: () => Promise<Readonly<Record<string, string | undefined>>>;
  /** Replaces the configured models, for tests. */
  providerFor?: (role: Role) => ModelProvider;
  /** The file of endpoints the user allowed to receive API keys (see `defaultTrustFile`). */
  trustFile: string;
  /**
   * Asks the user whether a custom endpoint in the project's config may receive an API key. Unset: unknown endpoints
   * are refused.
   */
  confirmEndpoint?: (endpoint: KeyedEndpoint) => Promise<boolean>;
  /** Replaces `fetch` for the model test (`session.checkModels`), for tests. */
  fetch?: typeof globalThis.fetch;
  /**
   * The file of what the chat may read and run (see `defaultPermissionsFile`); shared with the CLI. Unset: the chat
   * can't read files or run commands.
   */
  permissionsFile?: string;
  /** The user's home folder, for `~` in permission rules. Defaults to the OS's. */
  home?: string;
  /**
   * Opens and screenshots web pages for the design review and design references (an offscreen window in the app).
   * Unset: the design review checks only the code, and linked pages aren't screenshotted.
   */
  renderPage?: PageRenderer;
  /** The window's terminals, which the chat may look at to find out why something fails. Unset: it has none. */
  terminals?: RunningAppOptions["terminals"];
  /** Lists the computer's processes, for tests. Unset: the system's own listing. */
  listProcesses?: RunningAppOptions["listProcesses"];
}

/** The session behind one window: RPC handlers for its project, plus a way to stop work when the window closes. */
export interface SessionService {
  handlers: SessionHandlers;
  /** Cancels the action in progress, if any. */
  dispose(): void;
  /** What the action in progress is, in a few words (such as "Write the plan"); undefined when nothing runs. */
  busyWith(): string | undefined;
  /** Cancels the action in progress, if any, and resolves once it has stopped and saved what it finished. */
  stop(): Promise<void>;
}

/** One action at a time: what it reports back, built up as it runs. */
interface ActionContext {
  signal: AbortSignal;
  notices: string[];
  /** What the action finished that now waits for the user, if anything (see `SessionServiceOptions.onReady`). */
  ready?: ReadyStep;
  /** The chat turn the action is recorded as; undefined for actions the chat doesn't show (settings, layout). */
  turn: ChatTurnBuilder | undefined;
  /** Saves the action's finished work so it can be resumed if it is interrupted; undefined when it isn't saved. */
  journal: ResumeJournal | undefined;
  /** Why the step after a saved decision failed, if it did: the action itself went well (see `followUp`). */
  followUpFailure?: unknown;
}

/** A short name for the step `trigger` started, such as "Write the plan" or "Your message: Add a --verbose flag". */
export function stepLabel(trigger: ChatTrigger): string {
  if (trigger.type === "action") return trigger.label;
  return t`Your message: ${excerpt(trigger.text)}`;
}

/** The start of a message, on one line, to name it by. */
function excerpt(message: string): string {
  const text = message.replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** The fix to queue for a message, from what the chat decided about it. */
function fixRequest(message: string, { triage, move }: TriageResult): FixRequest {
  const found = move?.note?.trim() ? `\n\nWhat LarkCode found out:\n${move.note.trim()}` : "";
  return {
    request: `${message}${found}`,
    change: triage.change ?? undefined,
    estimatedLines: triage.estimatedLines,
    place: FixPlaceSchema.safeParse(move?.chunkId).data,
  };
}

/** The big request to save for a message, from what the chat decided about it. */
function bigRequest(
  message: string,
  attachments: readonly ChatAttachment[],
  { triage, move }: TriageResult,
): NewBigRequest {
  const { title = "", suggested = "next-plan", place = null } = triage.bigRequest ?? {};
  return { title, request: move?.note?.trim() || message, attachments, suggested, place };
}

/**
 * Drives the session in one project for a client, the way the CLI commands do: each action runs the core step,
 * then the step that naturally follows it (approving a chunk shows the next one, approving a change of direction
 * re-plans). Only one action runs at a time; `session.cancel` aborts it. Progress and the planner's clarifying
 * questions go to the client as notifications.
 */
export function createSessionService(options: SessionServiceOptions): SessionService {
  const root = resolve(options.projectRoot);
  const { env, notify } = options;
  const questions = new Map<string, (answer: string) => void>();
  let running: { controller: AbortController; label: string; stopped: Promise<void> } | undefined;
  let questionCount = 0;
  /** The chat turn of the action in progress: its steps and reasoning are collected here as they happen. */
  let turn: ChatTurnBuilder | undefined;
  /** The resume journal of the action in progress (see `ResumeJournal`). */
  let journal: ResumeJournal | undefined;
  /** The notices of the action in progress, which become its reply in the chat. */
  let notices: string[] | undefined;
  /** The next chunk being written in the background while the user reviews the current one. */
  let prefetching:
    | { controller: AbortController; done: Promise<void>; output: BackgroundOutput; base?: PrefetchBase }
    | undefined;

  /** Tells the client about a step of the action in progress, and records it in the action's chat turn. */
  const progress = (message: string): void => {
    turn?.addStep("step", message);
    notify("session.progress", { message });
  };

  /** Shows streamed reasoning (or the chat's own assessment) live, and records it in the action's chat turn. */
  const reasoning = (delta: string): void => {
    if (delta === "") return;
    turn?.addReasoning(delta);
    notify("session.reasoning", { delta });
  };

  /** Shows a sub-step of the action in progress (see `Activity`), updating its line when its key reports again. */
  const activity = ({ key, message, done, isNote }: Activity): void => {
    turn?.addActivity(key, message, isNote ? "note" : "step");
    notify("session.progress", { message, key, ...(done ? { done } : {}), ...(isNote ? { note: true } : {}) });
  };

  const onProgress = (event: ProgressEvent): void => {
    const message = describeProgress(event);
    if (message) progress(message);
    // A warning is worth a line in the reply, not just a step.
    if (isWarningEvent(event)) notices?.push(event.message);
  };

  /** Shows what the action in progress says, or background work it waits for (see `BackgroundOutput`). */
  const show = (said: OutputEvent): void => {
    switch (said.type) {
      case "progress":
        onProgress(said.event);
        break;
      case "activity":
        activity(said.activity);
        break;
      case "model-call":
        turn?.breakReasoning();
        break;
      case "reasoning":
        reasoning(said.delta);
        break;
      default:
        assertNever(said);
    }
  };

  /** Passes a model's streamed reasoning on to `emit`; each call starts a new block. */
  const showingReasoning = (provider: ModelProvider, emit: (said: OutputEvent) => void): ModelProvider => ({
    id: provider.id,
    capabilities: provider.capabilities,
    generateText: (request) => {
      emit({ type: "model-call" });
      return provider.generateText({
        ...request,
        onReasoning: (delta) => {
          request.onReasoning?.(delta);
          emit({ type: "reasoning", delta });
        },
      });
    },
  });

  const trust = endpointTrust(new EndpointTrustStore(options.trustFile), options.confirmEndpoint);
  /** The model for each role, answering from the resume journal what the action already asked before it stopped. */
  const providers = async (): Promise<(role: Role) => ModelProvider> => {
    const current = journal;
    const journaled = (provider: ModelProvider) =>
      showingReasoning(current ? current.provider(provider) : provider, show);
    if (options.providerFor) {
      const providerFor = options.providerFor;
      return (role) => journaled(providerFor(role));
    }
    const environment = await env();
    const config = await sizedConfig(environment);
    const guided = guidedRoleProviders(config, environment);
    return (role) => journaled(guided(role));
  };

  /** The project's config, with the context window each model's provider lists for it. */
  const sizedConfig = async (environment: Readonly<Record<string, string | undefined>>): Promise<Config> =>
    withModelWindows(await new HarnessStore(root).readConfig(), {
      env: environment,
      fetch: options.fetch,
      trustFile: options.trustFile,
    });

  /** The model for each role; the roles that design and write code get the project's instructions and skills. */
  const guidedRoleProviders = (config: Config, environment: Readonly<Record<string, string | undefined>>) => {
    const store = new HarnessStore(root);
    return guidedProviders(
      root,
      // The log is innermost, so it measures the whole prompt, instructions and skills included.
      (role) => loggingCalls(providerForRole(config, role, { env: environment, trust }), role, store),
      { home: options.home ?? homedir(), env: environment },
    );
  };

  /** True once the service is being closed, so nothing new starts in the background. */
  let isStopped = false;
  /** Set while fixes and approved requests join the plan between two steps; a step the user starts meanwhile waits for it. */
  let addingFixes: Promise<void> | undefined;

  /**
   * Work on requests that wait, done in the background while the user goes on with the chunk on show. `start` runs
   * `step` until it returns false, unless that is already under way. What it plans joins the plan between two steps
   * (see `addFixesWhenIdle`).
   */
  const backgroundPlanner = (what: string, step: (options: DraftBigRequestOptions) => Promise<boolean>) => {
    let current: { controller: AbortController; done: Promise<void> } | undefined;
    return {
      start: (): void => {
        if (current) return;
        const controller = new AbortController();
        const plan = async () => {
          const environment = await env();
          const providerFor = options.providerFor ?? guidedRoleProviders(await sizedConfig(environment), environment);
          while (await step({ providerFor, signal: controller.signal })) {
            // The next one, until none is left.
          }
        };
        let hasFailed = false;
        // Its own listener, so a step running meanwhile doesn't show this work as its own.
        const done = withActivity(() => {}, plan)
          .catch((err: unknown) => {
            hasFailed = true;
            if (!controller.signal.aborted) console.warn(`LarkCode: couldn't plan ${what}`, err);
          })
          .finally(() => {
            if (current?.controller === controller) current = undefined;
          });
        current = { controller, done };
        // After a failure, the next step the user takes tries again.
        void done.then(() => (hasFailed ? undefined : startPlanningIfWaiting()));
      },
      /** Ends when the work under way does. */
      done: () => current?.done,
      abort: () => current?.controller.abort(),
    };
  };

  const fixPlanner = backgroundPlanner(t`the fixes that wait`, (planning) => planQueuedFix(root, planning));

  /** Drafts what the big requests change in the plan; each then waits for the user's review. */
  const requestPlanner = backgroundPlanner(t`what to add to the plan`, async (planning) => {
    const drafted = await draftBigRequest(root, planning);
    if (!drafted) return false;
    if (isStopped) return true;
    notify("session.updated", { view: await readSessionView(root) });
    if ((await bigRequests(root)).some(({ id, state }) => id === drafted.id && state === "review")) {
      options.onReady?.({ kind: "lld-changes" });
    }
    return true;
  });

  /**
   * Goes on with the fixes and big requests that wait, if any: after each step, when the user says where one goes, and
   * when the project opens. Those that are ready join the plan, and the others are planned.
   */
  const startPlanningIfWaiting = async (): Promise<void> => {
    if (isStopped) return;
    const [waiting, toDraft, hasApproved] = await Promise.all([
      waitingFixes(root).catch(() => []),
      nextToDraft(root).catch(() => undefined),
      hasApprovedRequests(root).catch(() => false),
    ]);
    if (isStopped) return;
    if (readyFixes(waiting).length > 0 || hasApproved) addFixesWhenIdle();
    if (waiting.some((fix) => fix.planned === null)) fixPlanner.start();
    if (toDraft) requestPlanner.start();
  };

  /**
   * Adds the fixes planned so far and the big requests the user approved to the plan, as part of the action in
   * progress, and says so.
   */
  const addFixes = async (ctx: ActionContext): Promise<void> => {
    const { next, last } = await addPlannedFixes(root, { signal: ctx.signal });
    // The chunk being written ahead comes after the fix now: once it is done, the fix is written, and then it is moved.
    if (next.length > 0 && prefetching) isPrefetchBehind = true;
    if (next.length > 0)
      ctx.notices.push(
        next.length === 1
          ? t`Planned ${fixNames(next)} and added it to the plan as the next chunk.`
          : t`Planned ${fixNames(next)} and added them to the plan as the next chunks.`,
      );
    if (last.length > 0)
      ctx.notices.push(
        last.length === 1
          ? t`Planned ${fixNames(last)} and added it to the plan as the last chunk.`
          : t`Planned ${fixNames(last)} and added them to the plan as the last chunks.`,
      );
    for (const { title, chunks, before } of await addApprovedRequests(root, { signal: ctx.signal })) {
      // The chunk being written ahead may now come after the new ones.
      if (before && prefetching) isPrefetchBehind = true;
      const where = before ? t`before **${before.title}**` : t`at the end`;
      ctx.notices.push(
        t`Added **${title}** to the plan: ${chunks.length} new chunk${chunks.length === 1 ? "" : "s"} ${where}. The HLD and the LLD say what changed.`,
      );
    }
  };

  /**
   * Adds what is ready to join the plan when no step is running, as a chat turn of its own, and shows the client the
   * new plan. A step that is running adds it itself when it ends.
   */
  const addFixesWhenIdle = (): void => {
    if (running || addingFixes || isStopped) return;
    addingFixes = run({ type: "action", label: t`Add to the plan` }, addFixes, { savesWork: false, isOwn: true })
      .then(({ view }) => {
        if (!isStopped) notify("session.updated", { view });
      })
      .catch((err: unknown) => console.warn("LarkCode: couldn't add the planned fix", err))
      .finally(() => {
        addingFixes = undefined;
      });
  };

  /** Set when the chunk on show was sent back while the next one was being written, which then has to be moved onto it. */
  let isPrefetchBehind = false;

  /**
   * Starts writing the next chunk of a just-in-time plan in the background (see `prefetchNextChunk`), unless that is
   * already under way. It runs outside `exclusive`, so the user can take the quiz or read the chunk meanwhile. What it
   * says stays out of the chat until the user waits for it (see `presentNext`).
   */
  const startPrefetch = (): void => {
    if (prefetching) return;
    const controller = new AbortController();
    const output = new BackgroundOutput();
    const emit = (said: OutputEvent) => output.emit(said);
    const write = async () => {
      const environment = await env();
      const providerFor = options.providerFor ?? guidedRoleProviders(await sizedConfig(environment), environment);
      await prefetchNextChunk(root, {
        providerFor: (role) => showingReasoning(providerFor(role), emit),
        env: environment,
        signal: controller.signal,
        renderPage: options.renderPage,
        onProgress: (event) => emit({ type: "progress", event }),
        onStarted: (base) => {
          if (prefetching?.controller === controller) prefetching.base = base;
        },
      });
    };
    // Its own listener, as it may start inside an action whose activities would otherwise get this one's too.
    const done = withActivity((said) => emit({ type: "activity", activity: said }), write)
      .catch((err: unknown) => {
        // Only a head start is lost: when the user moves on, the chunk is written then, and any error shows there.
        if (controller.signal.aborted) return;
        console.warn("LarkCode: couldn't prepare the next chunk ahead of time", err);
        const message = t`I couldn't finish the chunk I had started, so I'm writing it again. ${errorText(err)}`;
        emit({ type: "activity", activity: { key: "background-failed", message, done: true, isNote: true } });
      })
      .finally(() => {
        if (prefetching?.controller !== controller) return;
        prefetching = undefined;
        if (!isPrefetchBehind) return;
        isPrefetchBehind = false;
        void startPrefetchIfWaiting();
      });
    prefetching = { controller, done, output };
  };

  /**
   * Starts writing the next chunk in the background when the session waits on the user with one to write: after any
   * step, and when the project opens. A head start only, so anything in the way (no LarkCode state yet, a plan written
   * ahead of time) just means no prefetch.
   */
  const startPrefetchIfWaiting = async (): Promise<void> => {
    if (prefetching || running) return;
    if (await canPrefetchNextChunk(root).catch(() => false)) startPrefetch();
  };

  /** Asks the user the planner's question, unless they answered it before the action was interrupted. */
  const ask = (signal: AbortSignal) => (question: string, suggestions: readonly string[]) => {
    const current = journal;
    if (!current) return askUser(signal, question, suggestions);
    return current
      .answer(question, suggestions, () => askUser(signal, question, suggestions))
      .then((saved) => {
        if (saved.isSaved) {
          turn?.addStep("question", question);
          turn?.addStep("answer", saved.answer || t`(no answer)`);
        }
        return saved.answer;
      });
  };

  const askUser = (signal: AbortSignal, question: string, suggestions: readonly string[]) =>
    new Promise<string>((resolveAnswer, rejectAnswer) => {
      turn?.addStep("question", question);
      questionCount += 1;
      const questionId = `q${questionCount}`;
      const onAbort = () => {
        questions.delete(questionId);
        rejectAnswer(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      questions.set(questionId, (raw) => {
        signal.removeEventListener("abort", onAbort);
        const answer = resolveSuggestedAnswer(raw, suggestions);
        turn?.addStep("answer", answer || t`(no answer)`);
        resolveAnswer(answer);
      });
      notify("session.question", { questionId, question, suggestions: [...suggestions] });
    });

  /**
   * What the chat needs to read files and run commands: the user's permissions, and the user to ask when they say
   * so. Undefined without a permissions file.
   */
  const chatTools = async (ctx: ActionContext): Promise<ChatToolsOptions | undefined> => {
    if (options.permissionsFile === undefined) return undefined;
    const [config, environment] = await Promise.all([new HarnessStore(root).readConfig(), env()]);
    const home = options.home ?? homedir();
    return {
      permissions: new PermissionStore(options.permissionsFile),
      home,
      env: environment,
      secretEnvNames: apiKeyEnvNames(config),
      ask: async (question) => {
        const { text, suggestions } = permissionQuestion(question, { projectRoot: root, home });
        return permissionAnswer(await ask(ctx.signal)(text, suggestions), suggestions);
      },
      checkpoint: chatCheckpointer(root, { signal: ctx.signal }),
      onStep: progress,
      terminals: options.terminals,
      listProcesses: options.listProcesses,
      signal: ctx.signal,
    };
  };

  /**
   * Runs `action` as the only action in progress and returns its notices with the session afterwards. With a
   * `trigger`, the action is recorded in the chat as one turn: its steps, the models' reasoning, and its notices (or
   * its error) as the reply. `isOwn` marks a step LarkCode takes by itself, rather than one the user started.
   */
  const run = async (
    trigger: ChatTrigger | undefined,
    action: (ctx: ActionContext) => Promise<void>,
    { savesWork = true, isOwn = false }: { savesWork?: boolean; isOwn?: boolean } = {},
  ): Promise<ActionResult> => {
    const step = exclusive(trigger ? stepLabel(trigger) : t`Saving your changes`, async (signal) => {
      // Explain mode changes nothing in the project, so it saves nothing to resume either.
      const isJournaled =
        savesWork && trigger !== undefined && !(trigger.type === "message" && trigger.mode === "explain");
      const context: ActionContext = {
        signal,
        notices: [],
        turn: trigger && new ChatTurnBuilder(trigger, new Date()),
        journal: isJournaled ? await ResumeJournal.open(root, { trigger, signal }) : undefined,
      };
      turn = context.turn;
      journal = context.journal;
      notices = context.notices;
      if (trigger) options.onStart?.();
      try {
        await withActivity(activity, () => action(context));
      } catch (err) {
        await context.journal?.finish(err);
        if (context.turn) {
          context.turn.addReply(...forUi(context.notices), signal.aborted ? t`Cancelled.` : errorText(err));
          await record(context.turn, signal.aborted ? "cancelled" : "failed");
        }
        // The client shows the message as is, so it gets the app's wording too (see `errorText`).
        if (err instanceof LarkCodeError && errorText(err) !== err.message) {
          throw new LarkCodeError(errorText(err), { cause: err });
        }
        throw err;
      } finally {
        turn = undefined;
        journal = undefined;
        notices = undefined;
      }
      await context.journal?.finish(context.followUpFailure);
      // A fix planned while this step ran joins the plan now that the step is done with it.
      // One with no turn of its own leaves that to `addFixesWhenIdle`, so the chat says it.
      if (context.turn)
        await addFixes(context).catch((err: unknown) => console.warn("LarkCode: couldn't add the planned fix", err));
      if (context.turn) {
        context.turn.addReply(...forUi(context.notices));
        await record(context.turn, "done");
      }
      return context;
    });
    // Fixes that wait go on even when the step failed. LarkCode's own step adds them, so it doesn't start itself again.
    if (!isOwn) void step.then(startPlanningIfWaiting, startPlanningIfWaiting);
    const ctx = await step;
    // Whatever the step was, if the session now waits on the user, the next chunk can be written meanwhile.
    void startPrefetchIfWaiting();
    if (ctx.ready) options.onReady?.(ctx.ready);
    return { notices: forUi(ctx.notices), view: await readSessionView(root) };
  };

  /** Saves a finished turn to the chat. A chat that can't be written mustn't undo the action, so it only warns. */
  const record = async (builder: ChatTurnBuilder, outcome: "done" | "failed" | "cancelled"): Promise<void> => {
    try {
      await recordChatTurn(root, builder.finish(outcome));
    } catch (err) {
      console.warn("LarkCode: couldn't save the chat", err);
    }
  };

  /** Runs `action` as a chat turn started by the button `label`. */
  const act = (label: string, action: (ctx: ActionContext) => Promise<void>): Promise<ActionResult> =>
    run({ type: "action", label }, action);

  /**
   * Runs `action`, which only changes what the models are told of the conversation, as a chat turn that is itself no
   * part of it.
   */
  const actOnChat = (label: string, action: (ctx: ActionContext) => Promise<void>): Promise<ActionResult> =>
    run(
      { type: "action", label },
      async (ctx) => {
        if (ctx.turn) ctx.turn.route = "context";
        await action(ctx);
      },
      // Work an interrupted step saved must outlive this: it is no attempt at that step.
      { savesWork: false },
    );

  /** Runs `action` as the only action in progress, with a signal that `session.cancel` aborts. */
  async function exclusive<T>(label: string, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // Adding a planned fix takes a moment and isn't a step of the user's, so theirs waits rather than being refused.
    while (addingFixes) await addingFixes;
    if (running) {
      throw new LarkCodeError(t`LarkCode is still working on the last step. Wait for it to finish, or cancel it.`);
    }
    const controller = new AbortController();
    let markStopped = () => {};
    running = { controller, label, stopped: new Promise((resolveStopped) => (markStopped = resolveStopped)) };
    try {
      return await action(controller.signal);
    } catch (err) {
      if (controller.signal.aborted) throw new LarkCodeError(t`Cancelled.`, { cause: err });
      throw err;
    } finally {
      running = undefined;
      questions.clear();
      markStopped();
    }
  }

  /**
   * Runs the step that follows a decision. The decision is already saved, so a failure here is reported as a notice
   * (with how to retry) instead of failing the whole action.
   */
  const followUp = async (
    ctx: ActionContext,
    saved: string,
    step: () => Promise<void>,
    retryHint = textOf(RETRY_HINT),
  ): Promise<void> => {
    try {
      await step();
    } catch (err) {
      if (ctx.signal.aborted) {
        ctx.notices.push(t`Cancelled. ${saved}`);
        return;
      }
      if (!(err instanceof LarkCodeError)) throw err;
      ctx.followUpFailure = err;
      ctx.notices.push(err.message, `${saved} ${retryHint}`);
    }
  };

  /**
   * Goes on once every chunk in the plan is approved: when a fix is still being planned, waits for it and writes its
   * chunk, and otherwise says that the plan is built.
   */
  const finishPlan = async (ctx: ActionContext, done: string): Promise<void> => {
    const waiting = await waitingFixes(root);
    if (waiting.length === 0 && !(await hasApprovedRequests(root))) {
      ctx.notices.push(done);
      const open = (await bigRequests(root)).filter(({ state }) => state !== "next-plan");
      if (open.length > 0) ctx.notices.push(t`${fixNames(open)} can still join this plan: see the Plan tab.`);
      return;
    }
    if (waiting.some((fix) => fix.planned === null)) {
      narrate(t`I'm still planning ${fixNames(waiting)}. I'll write the code as soon as the planning is done.`);
      fixPlanner.start();
      await untilAborted(fixPlanner.done(), ctx.signal);
    }
    await addFixes(ctx);
    if (await isIdleNow()) {
      ctx.notices.push(
        t`I couldn't plan ${fixNames(waiting)} yet. It is saved, and I'll try again after your next step.`,
      );
      return;
    }
    return presentNext(ctx);
  };

  const presentNext = async (ctx: ActionContext, isFix = false): Promise<void> => {
    // A chunk being written in the background is likely the one about to be presented: let it finish and use it,
    // unless the user's edits or a new plan mean it no longer fits.
    if (!isFix && prefetching?.base && !(await isPrefetchUsable(root, prefetching.base))) stopPrefetch();
    if (!isFix && prefetching) {
      const { base, done, output } = prefetching;
      const what = base ? `**${base.planChunk.title}**` : t`the next chunk`;
      narrate(t`I started writing ${what} while you reviewed the last one, so I'm carrying on from where I am.`);
      const unfollow = output.follow(show);
      try {
        await done;
      } finally {
        unfollow();
      }
    }
    const result = await nextChunk(root, {
      providerFor: await providers(),
      env: await env(),
      renderPage: options.renderPage,
      onProgress,
      signal: ctx.signal,
      checkCache: ctx.journal?.checks,
    });
    for (const chunk of result.skipped) {
      ctx.notices.push(
        isAskedFix(chunk)
          ? t`I changed nothing for **${chunk.title}**: your code already does it.`
          : t`Skipped **${chunk.title}**: your code already does it.`,
      );
    }
    if (result.done) {
      return finishPlan(ctx, t`Every remaining chunk was already in your code: the whole plan is built.`);
    }
    if (isFix && !result.isNew) {
      // The fix needed no change to the code; the reply already says what was found. What is being written for the
      // next chunk still fits.
      isPrefetchBehind = false;
      ctx.notices.push(t`I left **${result.planChunk.title}** as it was, and it is waiting for you again.`);
    }
    if (result.isNew && result.planChunk.status === "approved") {
      ctx.notices.push(
        t`**${result.planChunk.title}** (${result.position} of ${result.total}) is back in your files as you approved it.`,
      );
    } else if (result.isNew) {
      ctx.notices.push(
        t`**${result.planChunk.title}** (${result.position} of ${result.total}) is in your files. Review it in the Changes tab, then approve it, reject it or go back.`,
      );
      const { position, total } = result;
      ctx.ready = { kind: "chunk", title: result.planChunk.title, position, total };
      if (isFix || isAskedFix(result.planChunk)) {
        const notice = restartNotice(
          await runningProcesses(root, { ...options, signal: ctx.signal }),
          result.chunk.changes.map(({ file }) => file),
        );
        if (notice) ctx.notices.push(notice);
      }
    }
    if (isJustInTime(await new HarnessStore(root).readAnswerKey())) startPrefetch();
  };

  const runReplan = async (ctx: ActionContext, feedback: string | undefined): Promise<void> => {
    const result = await replan(root, {
      providerFor: await providers(),
      env: await env(),
      feedback,
      onProgress,
      signal: ctx.signal,
      checkCache: ctx.journal?.checks,
    });
    if (result.outcome === "proposed") {
      ctx.notices.push(t`LarkCode proposes changes to the rest of the LLD. Look them over in the Plan tab.`);
      ctx.ready = { kind: "lld-changes" };
      return;
    }
    ctx.notices.push(t`No later chunk depends on the change, so the plan stays as it is.`);
    if (result.nextChunk) await presentNext(ctx);
    else ctx.notices.push(textOf(LAST_CHUNK));
  };

  /**
   * Gets the plan ready for the chunk after an approved one. Only a fix the user wants next holds them up, until it is
   * planned; any other goes on being planned in the background, and they are told so.
   */
  const settleFixes = async (ctx: ActionContext): Promise<void> => {
    const unplanned = (await waitingFixes(root)).filter((fix) => fix.planned === null);
    const wantedNext = unplanned.filter((fix) => fix.place === "next");
    if (wantedNext.length > 0) {
      narrate(t`I'm still planning ${fixNames(wantedNext)}. I'll write the code as soon as the planning is done.`);
      fixPlanner.start();
      await untilAborted(fixPlanner.done(), ctx.signal);
    }
    await addFixes(ctx);
    const others = (await waitingFixes(root)).filter((fix) => fix.planned === null);
    if (others.length === 0) return;
    ctx.notices.push(t`I'm still planning ${fixNames(others)} in the background, so I'm going on with the next chunk.`);
  };

  const approveAction = async (ctx: ActionContext): Promise<void> => {
    const result = await approve(root, {
      signal: ctx.signal,
      reconcile: { providerFor: await providers(), env: await env(), onProgress },
    });
    switch (result.approved) {
      case "spec":
        ctx.notices.push(t`Approved the HLD.`);
        return followUp(ctx, t`Your approval is saved.`, () => writePlan(ctx, undefined), textOf(RETRY_LLD_HINT));
      case "plan":
        ctx.notices.push(t`Approved the LLD (${result.chunkCount} chunks).`);
        return followUp(ctx, t`Your approval is saved.`, () => presentNext(ctx));
      case "review-pending":
        ctx.notices.push(t`LarkCode reviewed your edits and needs you: see the Review panel.`);
        return;
      case "chunk":
        if (!result.wasApproved) ctx.notices.push(t`Approved **${await chunkTitle(result.chunkId)}**.`);
        if (result.notesWarning) ctx.notices.push(result.notesWarning);
        if (result.commitWarning) ctx.notices.push(result.commitWarning);
        if (result.hasEdits) ctx.notices.push(t`Your own changes are kept, and later chunks build on them.`);
        if (result.replanning) return followUp(ctx, t`Your approval is saved.`, () => runReplan(ctx, undefined));
        if (result.nextChunk) {
          return followUp(ctx, t`Your approval is saved.`, async () => {
            await settleFixes(ctx);
            return presentNext(ctx);
          });
        }
        return followUp(ctx, t`Your approval is saved.`, () => finishPlan(ctx, textOf(LAST_CHUNK)));
      case "replan":
        ctx.notices.push(t`Updated the LLD.`);
        if (result.nextChunk) return followUp(ctx, t`Your approval is saved.`, () => presentNext(ctx));
        ctx.notices.push(textOf(LAST_CHUNK));
        return;
      default:
        return assertNever(result);
    }
  };

  /**
   * Writes a full spec for `request`, with the planner's clarifying questions, for the user to review. Attached text
   * files become part of the saved request; attached images are shown to the planner.
   */
  const writeFullSpec = async (
    ctx: ActionContext,
    request: string,
    attachments: LoadedAttachments = NO_ATTACHMENTS,
  ): Promise<void> => {
    progress(t`Asking the planner about your request...`);
    const result = await writeSpec(
      root,
      { kind: "request", request: withAttachments(request, attachments) },
      {
        providerFor: await providers(),
        ask: ask(ctx.signal),
        signal: ctx.signal,
        images: attachments.images,
        renderPage: options.renderPage,
      },
    );
    ctx.notices.push(
      t`Wrote the HLD: **${result.draft.title}**. Read it in the Plan tab, then approve it, or tell me what to change.`,
    );
    ctx.ready = { kind: "hld", title: result.draft.title };
  };

  const reviseSpec = async (
    ctx: ActionContext,
    feedback: string,
    attachments: LoadedAttachments = NO_ATTACHMENTS,
  ): Promise<void> => {
    progress(t`Revising the HLD...`);
    const result = await writeSpec(
      root,
      { kind: "feedback", feedback: withAttachments(feedback, attachments) },
      {
        providerFor: await providers(),
        ask: ask(ctx.signal),
        signal: ctx.signal,
        images: attachments.images,
        renderPage: options.renderPage,
      },
    );
    ctx.notices.push(t`Revised the HLD: **${result.draft.title}**. Approve it when it looks right.`);
    ctx.ready = { kind: "hld", title: result.draft.title };
  };

  const writePlan = async (
    ctx: ActionContext,
    feedback: string | undefined,
    { fresh = false }: { fresh?: boolean } = {},
  ): Promise<void> => {
    const result = await planSession(root, {
      providerFor: await providers(),
      env: await env(),
      feedback,
      fresh,
      onProgress,
      signal: ctx.signal,
      checkCache: ctx.journal?.checks,
    });
    const count = result.plan.chunks.length;
    ctx.notices.push(
      t`${feedback === undefined ? t`Wrote the LLD` : fresh ? t`Wrote a new LLD` : t`Revised the LLD`}: ${count} chunk${count === 1 ? "" : "s"}. Look it over in the Plan tab, then approve it.`,
    );
    ctx.ready = { kind: "lld", chunkCount: count };
  };

  /** Does a request in chunks split by feature, planned without review stops, and shows the first one. */
  const splitChange = async (
    ctx: ActionContext,
    request: string,
    attachments: LoadedAttachments = NO_ATTACHMENTS,
  ): Promise<void> => {
    const result = await startSplitChange(root, withAttachments(request, attachments), {
      providerFor: await providers(),
      env: await env(),
      onProgress,
      signal: ctx.signal,
      checkCache: ctx.journal?.checks,
      images: attachments.images,
      renderPage: options.renderPage,
    });
    const count = result.chunkCount;
    ctx.notices.push(t`Planned **${result.title}** in ${count} chunk${count === 1 ? "" : "s"}.`);
    return followUp(ctx, t`The LLD is saved.`, () => presentNext(ctx));
  };

  /** Does a small request in one chunk, straight away: no design, no plan, just the chunk. */
  const smallChange = async (ctx: ActionContext, small: SmallChangeRequest): Promise<void> => {
    const { title } = await startSmallChange(root, small, { signal: ctx.signal });
    progress(t`Doing it in one chunk: ${title}`);
    return followUp(ctx, t`Your request is saved.`, () => presentNext(ctx));
  };

  /**
   * Answers a message in explain mode: the explainer explains, and its notes on the code are saved as margin notes.
   * Nothing else changes.
   */
  const explainChat = async (ctx: ActionContext, message: string, attachments: LoadedAttachments): Promise<void> => {
    if (ctx.turn) ctx.turn.route = "explain";
    progress(t`Reading the project, the HLD and the conversation...`);
    const { answer, notes } = await explainMessage(root, message, {
      providerFor: await providers(),
      tools: await chatTools(ctx),
      signal: ctx.signal,
      attachments,
    });
    ctx.turn?.addReply(answer.reply);
    const count = notes.saved.length;
    if (count === 0) return;
    const files = [...new Set(notes.saved.map((note) => `\`${note.file}\``))].join(", ");
    progress(t`Saved ${count} margin note${count === 1 ? "" : "s"} on ${files}`);
    ctx.notices.push(
      t`Saved ${count} margin note${count === 1 ? "" : "s"} on ${files}. They stay beside the code in the Code panel until it changes.`,
    );
  };

  /** The mode a message is handled in: explain whenever the chat is saved in explain mode, whatever the client says. */
  const effectiveMode = async (mode: ChatMode): Promise<ChatMode> =>
    mode === "explain" || (await isReadOnly(new HarnessStore(root))) ? "explain" : mode;

  /**
   * Handles a chat message. In explain mode it is only explained. While a spec or plan is under review it is
   * feedback on it. Otherwise the planner reads
   * it: a question is answered; when idle, plan mode writes a full spec for any change, and code mode does a small
   * one in one chunk and offers the user a choice for one that is big or hard to size.
   */
  const chat = async (
    ctx: ActionContext,
    message: string,
    mode: ChatMode,
    attached: readonly ChatAttachment[],
  ): Promise<void> => {
    const attachments = await loadChatAttachments(root, attached);
    if (mode === "explain") return explainChat(ctx, message, attachments);
    const setRoute = (route: NonNullable<ChatTurnBuilder["route"]>) => {
      if (ctx.turn) ctx.turn.route = route;
    };

    progress(t`Reading the project and the conversation...`);
    const providerFor = await providers();
    const decided = await triageMessage(root, message, mode, {
      providerFor,
      tools: await chatTools(ctx),
      signal: ctx.signal,
      attachments,
    });
    const { triage, route, move, refusal, reply, pending, offers } = decided;
    ctx.turn?.breakReasoning();
    reasoning(triage.assessment);
    if (refusal !== undefined) {
      // The planner asked for a move code won't make: its reply may say the move was made, so code says why not.
      ctx.turn?.addReply(refusal);
      return setRoute("answer");
    }
    // When LarkCode overrode an "answer" to start new work, the planner's reply describes something that isn't
    // happening (often an earlier task's spec or approval), so it is replaced.
    const isOverridden =
      (triage.route === "answer" || triage.route === "session") &&
      (route === "quick" || route === "unsure" || route === "plan");
    ctx.turn?.addReply(
      isOverridden
        ? t`This is new work, so I'm starting it from scratch.`
        : (reply ?? withoutCliGuidance(triage.reply)),
    );
    if (route === "answer") return setRoute("answer");
    if (route === "session" && move) {
      setRoute("session");
      const isSmall = mode === "code" && isSmallSize(triage.estimatedLines);
      const small = isSmall ? { change: triage.change ?? undefined, estimatedLines: triage.estimatedLines } : undefined;
      const fix = fixRequest(withAttachments(message, attachments), decided);
      const big = bigRequest(message, attached, decided);
      return moveSession(ctx, move, { pending, offers, small, fix, big }, attachments);
    }
    if (route === "feedback") {
      setRoute("feedback");
      const { phase } = await new HarnessStore(root).readCursor();
      if (phase === "SPEC_REVIEW") return reviseSpec(ctx, message, attachments);
      // The plan's writers get attached text files in the feedback; images only reach the spec's writer.
      const feedback = withAttachments(message, attachments);
      if (phase === "PLAN_REVIEW") return (await isSmallTask()) ? redoSmall(ctx, feedback) : writePlan(ctx, feedback);
      return runReplan(ctx, feedback);
    }
    // New work covers every request still waiting for a plan, not just this message.
    const request = foldRequests(pending, message);
    if (pending.length > 0) ctx.notices.push(foldedNotice(pending));
    // The planner's read of this message says nothing about the requests folded in with it.
    const change = pending.length === 0 ? (triage.change ?? undefined) : undefined;
    if (mode === "code" && (route !== "quick" || pending.length > 0)) {
      setRoute("offer");
      const isUnsure = route !== "plan" && offers.every((offer) => offer.size === "unsure");
      if (ctx.turn) {
        ctx.turn.offer = {
          request,
          status: "open",
          ...(isUnsure ? { size: "unsure" as const } : {}),
          ...(change ? { change } : {}),
        };
      }
      ctx.notices.push(
        isUnsure
          ? t`I can't tell if this is small enough for one chunk. Do you want all of it in one chunk, which is quickest, or split into chunks by feature, so you review one piece at a time?`
          : t`This is bigger than a quick change. Want me to draft a full plan? I'll write a High Level Design (HLD) for you to review first, then a Low Level Design (LLD) that splits the work into small chunks.`,
      );
      return;
    }
    const kind = mode === "plan" ? "plan" : "one-chunk";
    setRoute(kind === "plan" ? "plan" : "quick");
    return startWork(
      ctx,
      { request, change, estimatedLines: triage.estimatedLines },
      kind,
      pending.length > 0,
      attachments,
    );
  };

  /**
   * Starts new work for a request (every request waiting to be started, folded together) the way `kind` says: a full
   * HLD, chunks split by feature, or one chunk. With `folds`, the turn takes over the open offers it covers. If the work fails or is cancelled before
   * anything was written, the request is kept as an open offer, so nothing the user asked for is lost.
   */
  const startWork = async (
    ctx: ActionContext,
    small: SmallChangeRequest,
    kind: OfferChoice,
    folds: boolean,
    attachments: LoadedAttachments,
  ): Promise<void> => {
    const { request, change } = small;
    const offer = { request, ...(change ? { change } : {}) };
    if (ctx.turn && folds) ctx.turn.offer = { ...offer, status: kind };
    try {
      await doRequest(ctx, small, kind, attachments);
    } catch (err) {
      if (ctx.turn && (await isIdleNow())) {
        ctx.turn.offer = { ...offer, status: "open", ...(kind === "plan" ? {} : { size: "unsure" as const }) };
      }
      throw err;
    }
  };

  /** Starts a new task for a request and does it the way `kind` says. */
  const doRequest = async (
    ctx: ActionContext,
    small: SmallChangeRequest,
    kind: OfferChoice,
    attachments: LoadedAttachments,
  ): Promise<void> => {
    if (await startNewTask(root, { signal: ctx.signal })) markStartsOver(ctx);
    switch (kind) {
      case "plan":
        return writeFullSpec(ctx, small.request, attachments);
      case "split":
        return splitChange(ctx, small.request, attachments);
      case "one-chunk":
        // The chunker can't see images, but it gets attached text files with the request.
        return smallChange(ctx, { ...small, request: withAttachments(small.request, attachments) });
      default:
        return assertNever(kind);
    }
  };

  /** True when no task is under way, so nothing was started. */
  const isIdleNow = async (): Promise<boolean> => {
    const cursor = await new HarnessStore(root).readCursor().catch(() => undefined);
    return cursor !== undefined && CHAT_IDLE_PHASES.includes(cursor.phase);
  };

  /** Marks the action's chat turn as starting the task over, so later prompts leave out the turns before it. */
  const markStartsOver = (ctx: ActionContext): void => {
    if (ctx.turn) ctx.turn.startsOver = true;
  };

  /** Steps back one chunk (or out of a review or a re-plan) and says what changed. */
  const goBack = async (ctx: ActionContext, discardEdits: boolean): Promise<void> => {
    stopPrefetch();
    const result = await back(root, { discardEdits, signal: ctx.signal });
    if (result.leftReview) ctx.notices.push(t`Left the review of your edits; your files are as they were.`);
    if (result.undone) {
      ctx.notices.push(
        t`Took **${await chunkTitle(result.undone.chunkId)}** out of your files (${result.undone.files.join(", ")}).`,
      );
    }
    if (!result.reopened) ctx.notices.push(t`Back at the LLD, before the first chunk.`);
    else ctx.notices.push(reopenedNotice(result.reopened));
  };

  /** What the user can do with the chunk they went back to: move on from an approved one, or decide on it again. */
  const reopenedNotice = (reopened: PlanChunk): string =>
    reopened.status === "approved"
      ? t`Showing **${reopened.title}**, which you approved. Press Next chunk to move on; the chunks after it come back as you left them. If you change this chunk, the approved ones after it are written again and need approving again.`
      : t`**${reopened.title}** is waiting for your decision again.`;

  /**
   * Stops writing a chunk in the background before the session moves back: it was for a chunk the user is leaving,
   * and moving on later shouldn't wait for it.
   */
  const stopPrefetch = (): void => {
    prefetching?.controller.abort();
    prefetching = undefined;
    isPrefetchBehind = false;
  };

  /** Rejects the chunk on show (or the proposed re-plan) and shows what comes next. */
  const rejectAction = async (ctx: ActionContext, reason: string | undefined, discardEdits: boolean): Promise<void> => {
    stopPrefetch();
    const result = await reject(root, { reason, discardEdits, signal: ctx.signal });
    if (result.rejected === "replan") {
      ctx.notices.push(t`Kept the old LLD. Later chunks will be rewritten to fit your code as they come.`);
      if (result.nextChunk) return followUp(ctx, t`Your decision is saved.`, () => presentNext(ctx));
      ctx.notices.push(textOf(LAST_CHUNK));
      return;
    }
    ctx.notices.push(t`Rejected **${await chunkTitle(result.chunkId)}** and took it out of your files.`);
    return followUp(ctx, t`Your rejection is saved.`, () => presentNext(ctx));
  };

  /** Puts a fix that isn't about the chunk on show in the queue; it is planned in the background after this step. */
  const queueFixAction = async (ctx: ActionContext, fix: FixRequest): Promise<void> => {
    const { id, title } = await queueFix(root, fix);
    const waiting = (await waitingFixes(root)).find((other) => other.id === id);
    const { chunkId } = await new HarnessStore(root).readCursor();
    const current = chunkId === null ? t`The current chunk` : `**${await chunkTitle(chunkId)}**`;
    ctx.notices.push(
      `${t`I'm planning **${title}** in the background as a chunk of its own. ${current} stays as it is.`} ${
        waiting?.asksPlace
          ? t`Should the fix be the next chunk or the last one?`
          : fix.place === "last"
            ? t`The fix comes last.`
            : t`The fix comes next.`
      }`,
    );
  };

  /** Moves a fix that waits to where the user wants it; it joins the plan there when the step ends. */
  const placeFixAction = async (ctx: ActionContext, fixId: string, place: FixPlace): Promise<void> => {
    const title = await placeFix(root, fixId, place);
    ctx.notices.push(place === "last" ? t`**${title}** comes last.` : t`**${title}** comes next.`);
  };

  /** Saves a big request, so the user never has to send it again, and says what happens to it. */
  const queuePlanAction = async (ctx: ActionContext, asked: NewBigRequest): Promise<void> => {
    const { title, state } = await saveBigRequest(root, asked);
    const saved = t`I saved **${title}**, so you don't have to ask again.`;
    switch (state) {
      case "undecided":
        ctx.notices.push(
          t`${saved} Should I add it to the current plan, or make it the next plan after this one? You can go on with this plan meanwhile.`,
        );
        return;
      case "drafting":
        ctx.notices.push(`${saved} ${textOf(DRAFTING_NOTICE)}`);
        return;
      default:
        ctx.notices.push(t`${saved} It is up next: start it from the Plan tab once this task is finished.`);
    }
  };

  /** Makes the user's change to a big request that waits, and says what happens now. */
  const changeRequestAction = async (ctx: ActionContext, id: string, change: BigRequestChange): Promise<void> => {
    const { title } = await changeBigRequest(root, id, change);
    switch (change.type) {
      case "place":
        ctx.notices.push(
          change.place === "this-plan"
            ? `**${title}**: ${textOf(DRAFTING_NOTICE)}`
            : t`**${title}** is up next, after this plan.`,
        );
        return;
      case "edit":
        ctx.notices.push(t`Saved your changes to **${title}**.`);
        return;
      case "remove":
        ctx.notices.push(t`Removed **${title}**.`);
        return;
      case "approve":
        // It joins the plan as this step ends. With nothing left to deliver, its first chunk is written right away.
        if (!(await isIdleNow())) return;
        return followUp(ctx, t`Your approval is saved.`, () => finishPlan(ctx, textOf(LAST_CHUNK)));
      case "revise":
        ctx.notices.push(t`I'm drafting what **${title}** changes again, in the background.`);
        return;
      default:
        return assertNever(change);
    }
  };

  /**
   * Starts a big request that waits as the next plan, which replaces the finished one. It stays saved until its HLD is
   * written, so a failure loses nothing. Requests still open in the chat are saved too, as the new task would drop them.
   */
  const startNextPlan = async (ctx: ActionContext, id: string | undefined): Promise<void> => {
    await requireIdle();
    const waiting = await bigRequests(root);
    const request = id === undefined ? waiting[0] : waiting.find((other) => other.id === id);
    if (!request) throw new LarkCodeError(t`That request is no longer waiting.`);
    const attachments = await loadChatAttachments(root, request.attachments).catch((err: unknown) => {
      // A file the user deleted since mustn't keep the request from being started.
      ctx.notices.push(t`I'm starting **${request.title}** without the files sent with it. ${errorText(err)}`);
      return NO_ATTACHMENTS;
    });
    for (const open of await openChatOffers(root)) {
      await saveBigRequest(root, { ...open, title: "", suggested: "next-plan", place: "next-plan" });
    }
    if (ctx.turn) ctx.turn.route = "plan";
    await doRequest(ctx, { request: request.request, change: undefined }, "plan", attachments);
    await changeBigRequest(root, request.id, { type: "remove" });
  };

  /**
   * Sends the chunk on show back to be fixed (see `fixChunk`) and shows it again, fixed. `waitingFixId` is the fix
   * waiting as its own chunk that this one takes over, if any.
   */
  const fixAction = async (ctx: ActionContext, problem: string, waitingFixId: string | null): Promise<void> => {
    // The next chunk goes on being written: it is moved onto the fix afterwards, rather than written twice.
    isPrefetchBehind = prefetching !== undefined;
    const result = await fixChunk(root, { problem, signal: ctx.signal });
    ctx.notices.push(t`**${await chunkTitle(result.chunkId)}** stays in your files as it is until the fix is ready.`);
    if (waitingFixId !== null) {
      if (prefetching?.base?.planChunk.id === waitingFixId) stopPrefetch();
      const title = await withdrawFix(root, waitingFixId);
      if (title) ctx.notices.push(t`**${title}** is no longer a chunk of its own.`);
    }
    return followUp(ctx, t`Your fix request is saved.`, () => presentNext(ctx, true));
  };

  /** Says what starting over took out of the user's files, and where it is kept. */
  const reportRestart = (ctx: ActionContext, { moved, undoneChunks: count, saved }: RestartResult): void => {
    if (moved) markStartsOver(ctx);
    if (count > 0) ctx.notices.push(t`Took ${count} chunk${count === 1 ? "" : "s"} out of your files.`);
    if (saved) {
      ctx.notices.push(t`Everything as it was is saved in the checkpoint \`${saved.ref}\`, in case you want it back.`);
    }
  };

  /** Whether the task under way is a small change, which has no LLD to write again. */
  const isSmallTask = async (): Promise<boolean> =>
    smallChangeOf(await new HarnessStore(root).readPlan()) !== undefined;

  /** Does the small change under way again, in one chunk, with what the user now wants different. */
  const redoSmall = async (ctx: ActionContext, note: string): Promise<void> => {
    stopPrefetch();
    progress(t`Saving a checkpoint, then doing the change again...`);
    const { restart: restarted, chunk } = await redoSmallChange(root, note, { signal: ctx.signal });
    reportRestart(ctx, restarted);
    progress(t`Doing it in one chunk: ${chunk.title}`);
    return followUp(ctx, t`Your request is saved.`, () => presentNext(ctx));
  };

  /**
   * Starts the task over from `target` (see `restartSession`) and says where it stands. With `note`, carries on
   * straight away: does a small change again, rewrites the plan or the spec from the note, or takes it as a new
   * request, done in one chunk when it is `small` and with a spec first otherwise.
   */
  const restart = async (
    ctx: ActionContext,
    target: RestartTarget,
    note: string | undefined,
    attachments: LoadedAttachments = NO_ATTACHMENTS,
    small?: SmallSize,
  ): Promise<void> => {
    const hasNote = note !== undefined && note.trim() !== "";
    if (target === "plan" && hasNote && (await isSmallTask()))
      return redoSmall(ctx, withAttachments(note, attachments));
    progress(textOf(RESTART_STEPS[target]));
    reportRestart(ctx, await restartSession(root, target, { signal: ctx.signal }));
    switch (target) {
      case "plan":
        // A note asks for a new plan: written from the HLD alone, never as a revision of the one thrown away.
        if (hasNote) return writePlan(ctx, withAttachments(note, attachments), { fresh: true });
        ctx.notices.push(
          t`Back at the LLD's review. Approve the LLD to start the chunks again, or tell me what to change.`,
        );
        return;
      case "spec":
        if (hasNote) return reviseSpec(ctx, note, attachments);
        ctx.notices.push(t`Back at the HLD's review. Approve it to plan again, or tell me what to change.`);
        return;
      case "fresh":
        if (hasNote && small) return smallChange(ctx, { ...small, request: withAttachments(note, attachments) });
        if (hasNote) return writeFullSpec(ctx, note, attachments);
        ctx.notices.push(t`Started over with a blank request. Describe what to build in the chat.`);
        return;
      default:
        return assertNever(target);
    }
  };

  /**
   * Goes back to chunk `chunkId`, an earlier one, so the task continues from there; or forward again to a later chunk
   * kept from before, through the approved ones in between.
   */
  const reopenChunk = async (ctx: ActionContext, chunkId: string): Promise<void> => {
    const store = new HarnessStore(root);
    const [cursor, plan] = await Promise.all([store.readCursor(), store.readPlan()]);
    const currentIndex = plan.chunks.findIndex((c) => c.id === cursor.chunkId);
    if (currentIndex !== -1 && plan.chunks.findIndex((c) => c.id === chunkId) > currentIndex) {
      return forwardTo(ctx, chunkId);
    }
    stopPrefetch();
    progress(t`Going back to ${await chunkTitle(chunkId)}...`);
    const result = await goToChunk(root, chunkId, { signal: ctx.signal });
    if (!result.moved) {
      ctx.notices.push(t`**${result.reopened.title}** is already the chunk on show.`);
      return;
    }
    const count = result.undoneChunks;
    ctx.notices.push(
      t`Took ${count} later chunk${count === 1 ? "" : "s"} out of your files and kept ${count === 1 ? "it" : "them"} for when you come forward again.`,
      reopenedNotice(result.reopened),
    );
    if (result.saved) {
      ctx.notices.push(
        t`Everything as it was is saved in the checkpoint \`${result.saved.ref}\`, in case you want it back.`,
      );
    }
  };

  /** Comes forward again to chunk `chunkId`, kept from before the user went back (see `forwardToChunk`). */
  const forwardTo = async (ctx: ActionContext, chunkId: string): Promise<void> => {
    progress(t`Going forward to ${await chunkTitle(chunkId)}...`);
    const result = await forwardToChunk(root, chunkId, {
      providerFor: await providers(),
      env: await env(),
      onProgress,
      signal: ctx.signal,
      checkCache: ctx.journal?.checks,
    });
    ctx.notices.push(
      result.reached.id === chunkId
        ? t`**${result.reached.title}** is back in your files${result.reached.status === "approved" ? t`, still approved` : ""}.`
        : t`Stopped at **${result.reached.title}**, which waits for your decision.`,
    );
    if (result.reached.status !== "approved") {
      const { chunks } = await new HarnessStore(root).readPlan();
      const position = chunks.findIndex((c) => c.id === result.reached.id) + 1;
      ctx.ready = { kind: "chunk", title: result.reached.title, position, total: chunks.length };
    }
  };

  /**
   * Makes the session move the user asked for in the chat: any button's action, so the chat can do everything the
   * app's buttons do. Core checked the move against the session's facts first (`checkSessionAction`).
   */
  const moveSession = async (
    ctx: ActionContext,
    move: SessionMove,
    {
      pending,
      offers,
      small,
      fix,
      big,
    }: Pick<TriageResult, "pending" | "offers"> & {
      small: SmallSize | undefined;
      fix: FixRequest;
      big: NewBigRequest;
    },
    attachments: LoadedAttachments,
  ): Promise<void> => {
    const startPending = (kind: OfferChoice): Promise<void> => {
      if (pending.length > 1) ctx.notices.push(foldedNotice(pending));
      const only = offers.length === 1 && note === undefined ? offers[0]?.change : undefined;
      return startWork(
        ctx,
        { request: foldRequests(pending, note), change: only },
        kind,
        pending.length > 0,
        attachments,
      );
    };
    const note = move.note ?? undefined;
    switch (move.action) {
      case "approve":
        return approveAction(ctx);
      case "reject":
        return rejectAction(ctx, note, false);
      case "fix-chunk":
        return fixAction(ctx, note ?? "", move.chunkId);
      case "queue-fix":
        return queueFixAction(ctx, fix);
      case "fix-next":
      case "fix-last":
        return placeFixAction(ctx, move.chunkId ?? "", move.action === "fix-next" ? "next" : "last");
      case "queue-plan":
        return queuePlanAction(ctx, big);
      case "add-to-plan":
        return changeRequestAction(ctx, move.chunkId ?? "", { type: "place", place: "this-plan" });
      case "plan-later":
        return changeRequestAction(ctx, move.chunkId ?? "", { type: "place", place: "next-plan" });
      case "approve-addition":
        return changeRequestAction(ctx, move.chunkId ?? "", { type: "approve" });
      case "change-addition":
        if (!note?.trim()) throw new LarkCodeError(t`Tell me what to change in it.`);
        return changeRequestAction(ctx, move.chunkId ?? "", { type: "revise", feedback: note });
      case "drop-request":
        return changeRequestAction(ctx, move.chunkId ?? "", { type: "remove" });
      case "start-next-plan":
        return startNextPlan(ctx, move.chunkId ?? undefined);
      case "back":
        return goBack(ctx, false);
      case "go-to-chunk":
        if (!move.chunkId)
          throw new LarkCodeError(t`Which chunk should I go back to? Name it, or pick it in the Plan tab.`);
        return reopenChunk(ctx, move.chunkId);
      case "restart-plan":
        return restart(ctx, "plan", note, attachments);
      case "restart-spec":
        return restart(ctx, "spec", note, attachments);
      case "start-fresh":
        return restart(ctx, "fresh", note, attachments, small);
      case "draft-hld":
        return startPending("plan");
      case "one-chunk":
        return startPending("one-chunk");
      case "split-chunks":
        return startPending("split");
      case "write-lld":
        return writePlan(ctx, undefined);
      case "next-chunk":
        return presentNext(ctx);
      case "take-quiz":
        return takeQuiz(ctx);
      case "skip-quiz":
        return skipTheQuiz(ctx);
      case "manual-tests":
        return getManualTests(ctx);
      case "skip-manual-tests":
        return skipTheManualTests(ctx);
      case "reexplain":
        return explainAgain(ctx, note);
      case "update-lld":
        return runReplan(ctx, undefined);
      default:
        return assertNever(move.action);
    }
  };

  const takeQuiz = async (ctx: ActionContext): Promise<void> => {
    const state = await startQuiz(root, { providerFor: await providers(), onProgress, signal: ctx.signal });
    if (!state.isNew) return;
    ctx.notices.push(t`Answer the questions in the Quiz panel.`);
    ctx.ready = { kind: "quiz", chunkTitle: await currentChunkTitle() };
  };

  const skipTheQuiz = async (ctx: ActionContext): Promise<void> => {
    await skipQuiz(root, { signal: ctx.signal });
    ctx.notices.push(t`Skipped the quiz.`);
  };

  const getManualTests = async (ctx: ActionContext): Promise<void> => {
    const { manualTests, isNew } = await startManualTests(root, {
      providerFor: await providers(),
      onProgress,
      signal: ctx.signal,
    });
    if (!isNew) return;
    ctx.notices.push(
      manualTests.tests.length === 0
        ? t`Nothing to test by hand in this chunk yet: approve it when you're ready.`
        : t`Try each test in the Manual tests panel and check it off when it works.`,
    );
    ctx.ready = { kind: "manual-tests", chunkTitle: await currentChunkTitle(), count: manualTests.tests.length };
  };

  const skipTheManualTests = async (ctx: ActionContext): Promise<void> => {
    await skipManualTests(root, { signal: ctx.signal });
    ctx.notices.push(t`Skipped the manual tests.`);
  };

  const explainAgain = async (ctx: ActionContext, focus: string | undefined): Promise<void> => {
    progress(t`Explaining the chunk again, another way...`);
    await reexplainChunk(root, { providerFor: await providers(), focus, signal: ctx.signal });
    ctx.notices.push(t`Explained the chunk again: see the Description panel.`);
  };

  /** @throws LarkCodeError while a task is under way, when new work can't start. */
  const requireIdle = async (): Promise<void> => {
    const { phase } = await new HarnessStore(root).readCursor();
    if (!CHAT_IDLE_PHASES.includes(phase)) {
      throw new LarkCodeError(t`Finish the current task first: approve or reject its remaining chunks.`);
    }
  };

  /** What to call a chunk in notices and labels: its title, which says what it is for. */
  const chunkTitle = async (id: string): Promise<string> =>
    chunkName(await new HarnessStore(root).readPlan().catch(() => ({ chunks: [] })), id);

  /** The title of the chunk on show. */
  const currentChunkTitle = async (): Promise<string> => {
    const { chunkId } = await new HarnessStore(root).readCursor();
    return chunkId === null ? t`This chunk` : chunkTitle(chunkId);
  };

  /** The chat label of the Approve button in the current phase. */
  const approveLabel = async (): Promise<string> => {
    const cursor = await new HarnessStore(root).readCursor().catch(() => undefined);
    switch (cursor?.phase) {
      case "SPEC_REVIEW":
        return t`Approve HLD`;
      case "PLAN_REVIEW":
        return t`Approve LLD`;
      case "REPLAN_REVIEW":
        return t`Take the new LLD`;
      default:
        return cursor?.chunkId ? t`Approve "${await chunkTitle(cursor.chunkId)}"` : t`Approve`;
    }
  };

  const rejectLabel = async (reason: string | undefined): Promise<string> => {
    const cursor = await new HarnessStore(root).readCursor().catch(() => undefined);
    if (cursor?.phase === "REPLAN_REVIEW") return t`Keep the old plan`;
    return reason ? t`Reject: ${reason}` : t`Reject`;
  };

  const handlers: SessionHandlers = {
    "session.getView": () => readSessionView(root),
    "session.init": ({ mode, provider, region }) =>
      run(undefined, async (ctx) => {
        if (provider && region === "china" && !providerRegions(provider).includes("china")) {
          throw new LarkCodeError(t`${provider} has no mainland-China endpoint; leave the region as global.`);
        }
        const models = provider ? modelsForProvider(provider, undefined, region) : undefined;
        // Read the keys first: a broken keys file should stop setup before anything is written.
        const environment = await env();
        const result = await initHarness(root, { mode, models, signal: ctx.signal });
        if (result.createdRepo) ctx.notices.push(t`Created a git repository for the project.`);
        const gitignoreNote = gitignoreMessage(result.gitignore);
        if (gitignoreNote) ctx.notices.push(gitignoreNote);
        ctx.notices.push(t`Set up LarkCode in this project (mode: ${textOf(MODE_LABELS[result.config.mode])}).`);
        if (!provider) {
          ctx.notices.push(t`Choose a model for each role in Settings… before you ask for an HLD.`);
          return;
        }
        ctx.notices.push(t`Every role uses ${provider}:${DEFAULT_SETUP_MODELS[provider]}; change models in Settings….`);
        const keyName = providerKeyName(provider);
        if (keyName && !hasProviderKey(provider, environment)) {
          ctx.notices.push(t`Add your ${keyName} under API keys… before you ask for an HLD.`);
        }
      }),
    "session.writeSpec": (params) =>
      "request" in params
        ? run({ type: "message", text: params.request, mode: "plan" }, (ctx) => writeFullSpec(ctx, params.request))
        : run({ type: "message", text: params.feedback, mode: "plan" }, (ctx) => reviseSpec(ctx, params.feedback)),
    "session.chat": async ({ message, mode, attachments = [], code }) => {
      const effective = await effectiveMode(mode);
      const attached = await saveChatAttachments(root, attachments);
      return run(
        {
          type: "message",
          text: message,
          mode: effective,
          ...(attached.length > 0 ? { attachments: attached } : {}),
          ...(code ? { code } : {}),
        },
        // The models read the selected code with the message, wherever it goes: an answer, feedback or new work.
        (ctx) => chat(ctx, withCodeSelection(message, code), effective, attached),
      );
    },
    "session.readAttachment": ({ attachment }) => readChatImage(root, attachment),
    "session.setChatMode": ({ mode }) =>
      run(undefined, async (ctx) => {
        await setChatMode(new HarnessStore(root), mode);
        if (mode === "explain") {
          ctx.notices.push(t`Explain mode: LarkCode only explains, and changes nothing until you switch back.`);
        }
      }),
    "session.compactChat": ({ focus }) =>
      actOnChat(
        focus === undefined ? t`Compact the conversation` : t`Compact the conversation: ${focus}`,
        async (ctx) => {
          const store = new HarnessStore(root);
          const role = (await isReadOnly(store)) ? "explainer" : "planner";
          progress(t`Summarizing the conversation...`);
          const result = await compactConversation({
            store,
            chat: await store.readChat(),
            provider: (await providers())(role),
            role,
            focus,
            signal: ctx.signal,
          });
          ctx.notices.push(
            result === undefined
              ? t`There's nothing to compact: the conversation is still short, or is already a summary.`
              : t`Compacted ${result.turns} exchange${result.turns === 1 ? "" : "s"}, from about ${formatTokens(result.tokensBefore)} tokens to ${formatTokens(result.tokensAfter)}. Your next message sends the summary instead. The messages stay here for you.`,
          );
        },
      ),
    "session.clearChat": () =>
      actOnChat(t`Clear the conversation`, async (ctx) => {
        markStartsOver(ctx);
        ctx.notices.push(
          t`Cleared. I won't look back at the earlier messages. Your files, and the HLD, LLD and chunks of any task under way, are as they were.`,
        );
      }),
    "session.listFiles": () => listBrowsableFiles(root),
    "session.readFile": ({ path }) => readBrowsableFile(root, path),
    "session.chunkCommits": async () => (await listChunkCommits(root)).map(toChunkCommitView),
    "session.changedSinceApproval": async () => {
      const cursor = await new HarnessStore(root).readCursor();
      if (cursor.chunkId === null) return false;
      return changedSinceApproval(new GitHelper(root), cursor.chunkId);
    },
    "session.tokenUsage": () => readTokenUsage(root),
    "session.contextUsage": async () => readContextUsage(root, await env()),
    "session.revertCommit": async ({ sha, files }) => {
      const commit = (await listChunkCommits(root)).find((c) => c.sha === sha);
      const title = commit?.title ?? sha.slice(0, 7);
      const where = files === undefined ? "" : files.length === 1 ? t` in ${files[0]}` : t` in ${files.length} files`;
      return act(t`Revert "${title}"${where}`, async (ctx) => {
        const result = await revertChunkCommit(root, { commit: sha, files });
        ctx.notices.push(
          t`Reverted **${title}** in ${result.files.join(", ")} with a new commit (${result.sha.slice(0, 7)}).`,
        );
      });
    },
    "session.takeOffer": ({ turnId, choice }) =>
      act(textOf(OFFER_CHOICE_LABELS[choice]), async (ctx) => {
        await requireIdle();
        const offer = await takeChatOffer(root, turnId, choice);
        const attachments = await loadChatAttachments(root, offer.attachments);
        if (ctx.turn) ctx.turn.route = choice === "plan" ? "plan" : "quick";
        try {
          return await doRequest(ctx, offer, choice, attachments);
        } catch (err) {
          // Nothing was written: the requests still wait for a plan, so the offer stays open to try again.
          if (await isIdleNow()) await reopenChatOffer(root, turnId);
          throw err;
        }
      }),
    "session.approve": async () => act(await approveLabel(), approveAction),
    "session.plan": ({ feedback }) =>
      feedback === undefined
        ? act(t`Write the LLD`, (ctx) => writePlan(ctx, undefined))
        : run({ type: "message", text: feedback, mode: "plan" }, (ctx) => writePlan(ctx, feedback)),
    "session.next": () => act(t`Next chunk`, presentNext),
    "session.back": ({ discardEdits }) =>
      act(discardEdits ? t`Back, discarding my edits` : t`Back`, (ctx) => goBack(ctx, discardEdits)),
    "session.reject": async ({ reason, discardEdits }) =>
      act(await rejectLabel(reason), (ctx) => rejectAction(ctx, reason, discardEdits)),
    "session.restart": ({ to }) => act(textOf(RESTART_LABELS[to]), (ctx) => restart(ctx, to, undefined)),
    "session.goToChunk": async ({ chunkId }) =>
      act(t`Go back to "${await chunkTitle(chunkId)}"`, (ctx) => reopenChunk(ctx, chunkId)),
    "session.replan": ({ feedback }) =>
      feedback === undefined
        ? act(t`Update the LLD`, (ctx) => runReplan(ctx, undefined))
        : run({ type: "message", text: feedback, mode: "plan" }, (ctx) => runReplan(ctx, feedback)),
    "session.startQuiz": () => act(t`Take the quiz`, takeQuiz),
    "session.submitQuiz": ({ answers }) =>
      act(t`Submit quiz answers`, async (ctx) => {
        const { result } = await submitQuiz(root, answers, { signal: ctx.signal });
        ctx.notices.push(
          result.passed
            ? t`You passed the quiz (${percent(result.score)}). Approve the chunk when you're ready.`
            : t`Not passed yet: ${percent(result.score)}, and ${percent(result.passThreshold)} passes. Ask for new questions in the Quiz panel.`,
        );
      }),
    "session.skipQuiz": () => act(t`Skip the quiz`, skipTheQuiz),
    "session.startManualTests": () => act(t`Get manual tests`, getManualTests),
    "session.checkManualTests": ({ numbers, checked }) =>
      run(undefined, async () => {
        await checkManualTests(root, { numbers, checked });
      }),
    "session.skipManualTests": () => act(t`Skip manual tests`, skipTheManualTests),
    "session.reexplain": ({ focus }) =>
      act(focus ? t`Re-explain: ${focus}` : t`Re-explain`, (ctx) => explainAgain(ctx, focus)),
    "session.decideReviewItem": ({ item, decision }) =>
      act(decision === "accept" ? t`Accept item ${item}` : t`Keep my code for item ${item}`, async (ctx) => {
        await decideReviewItem(root, item, decision, { signal: ctx.signal });
        ctx.notices.push(
          decision === "accept" ? t`Applied item ${item} to your files.` : t`Kept your code for item ${item}.`,
        );
      }),
    "session.answerReviewItem": (params) =>
      act(t`Answer item ${params.item}`, async (ctx) => {
        const { item } = params;
        await answerReviewItem(root, item, "category" in params ? params.category : { text: params.text }, {
          providerFor: await providers(),
          env: await env(),
          onProgress,
          signal: ctx.signal,
        });
        ctx.notices.push(t`Recorded your answer for item ${item}.`);
      }),
    "session.saveLayout": ({ layout }) =>
      run(undefined, async (ctx) => {
        await saveLayout(root, layout);
        ctx.notices.push(
          layout.preset === "custom"
            ? t`Saved this layout for this project.`
            : t`Saved the ${layout.preset} layout as the project's layout.`,
        );
      }),
    // Not `exclusive`: the user may answer while the next chunk is written. Only the queue changes here; the fix joins
    // the plan between steps.
    "session.placeFix": async ({ fixId, place }) => {
      await placeFix(root, fixId, place);
      await startPlanningIfWaiting();
      while (addingFixes) await addingFixes;
      return { notices: [], view: await readSessionView(root) };
    },
    // Not `exclusive`, for the same reason: only the list of requests changes here. With nothing left to deliver,
    // approving one goes straight on to its first chunk, which is a step.
    "session.changeRequest": async ({ id, change }) => {
      if (change.type === "approve" && !running && (await isIdleNow())) {
        return act(t`Approve what is added to the plan`, (ctx) => changeRequestAction(ctx, id, change));
      }
      await changeBigRequest(root, id, change);
      await startPlanningIfWaiting();
      while (addingFixes) await addingFixes;
      return { notices: [], view: await readSessionView(root) };
    },
    "session.startNextPlan": ({ id }) => act(t`Start next plan`, (ctx) => startNextPlan(ctx, id)),
    // Not `exclusive`: a step can run for many minutes, and the user mustn't have to wait for it to save.
    "session.saveSettings": async ({ settings, base }) => {
      const { changes } = await saveSettings(root, settings, base);
      void startPrefetchIfWaiting();
      const notice =
        changes.length === 0
          ? t`Nothing changed in the settings.`
          : t`Saved the project's settings. ${changes.join(". ")}.`;
      return { notices: [notice], view: await readSessionView(root) };
    },
    "session.checkModels": () =>
      exclusive(t`Testing the models`, async (signal) => {
        const store = new HarnessStore(root);
        if (!(await store.exists())) throw new LarkCodeError(t`LarkCode isn't set up in ${root}. Set it up first.`);
        const targets = modelCheckTargets(await store.readConfig());
        if (targets.length === 0) {
          throw new LarkCodeError(t`No models are set yet. Choose one for each role, save, then test them.`);
        }
        progress(t`Testing ${targets.length} model${targets.length === 1 ? "" : "s"} with a sample planner prompt...`);
        const results = await checkModels(targets, { env: await env(), fetch: options.fetch, trust, signal });
        return results.map(toModelCheckView);
      }),
    // Not `exclusive`: Settings can be open while a step runs.
    "session.listModels": async (source) => {
      const { models, from, problem } = await listModels(source, { env: await env(), fetch: options.fetch, trust });
      return {
        models: models.map(({ id, name, contextWindow }) => ({ id, name, contextWindow: contextWindow ?? null })),
        from,
        problem: problem === undefined ? null : withoutCliGuidance(problem) || problem,
      };
    },
    "session.answerQuestion": async ({ questionId, answer }) => {
      const resolveAnswer = questions.get(questionId);
      if (!resolveAnswer) throw new LarkCodeError(t`That question is no longer waiting for an answer.`);
      questions.delete(questionId);
      resolveAnswer(answer);
      return null;
    },
    "session.cancel": async () => {
      running?.controller.abort();
      prefetching?.controller.abort();
      return null;
    },
    "session.recover": ({ method }) =>
      run(undefined, async (ctx) => {
        ctx.notices.push(...(await recoverHarness(root, method, { signal: ctx.signal })));
      }),
    "session.discardResume": () =>
      run(undefined, async (ctx) => {
        await new HarnessStore(root).removeResumeJournal();
        ctx.notices.push(t`Discarded the saved work. Running the step again starts from scratch.`);
      }),
  };

  // A project opened while a chunk waits for review gets its next chunk written now, not on approval.
  void startPrefetchIfWaiting();
  void startPlanningIfWaiting();
  return {
    handlers: refusedInExplainMode(root, handlers),
    dispose: () => {
      isStopped = true;
      fixPlanner.abort();
      requestPlanner.abort();
      running?.controller.abort();
      prefetching?.controller.abort();
    },
    busyWith: () => running?.label,
    stop: async () => {
      const current = running;
      const background = prefetching;
      const planning = [fixPlanner.done(), requestPlanner.done()];
      isStopped = true;
      fixPlanner.abort();
      requestPlanner.abort();
      current?.controller.abort();
      background?.controller.abort();
      await Promise.all([current?.stopped, background?.done, ...planning, addingFixes]);
    },
  };
}

/**
 * Whether each method may run in explain mode: `read` methods change nothing in the project or the session (layout
 * and settings are the app's own preferences); `write` methods are refused. A record, so a new method can't be added
 * without deciding. Core refuses the same changes again (`assertNotReadOnly`), so this is the first of two locks.
 */
export const EXPLAIN_MODE_ACCESS: Readonly<Record<SessionMethod, "read" | "write">> = {
  "session.getView": "read",
  "session.init": "write",
  "session.writeSpec": "write",
  "session.chat": "read",
  "session.setChatMode": "read",
  // Only what the models are told of the chat: nothing in the project or the session moves.
  "session.compactChat": "read",
  "session.clearChat": "read",
  "session.listFiles": "read",
  "session.readFile": "read",
  "session.chunkCommits": "read",
  "session.changedSinceApproval": "read",
  "session.tokenUsage": "read",
  "session.contextUsage": "read",
  "session.revertCommit": "write",
  "session.readAttachment": "read",
  "session.takeOffer": "write",
  "session.approve": "write",
  "session.plan": "write",
  "session.next": "write",
  "session.back": "write",
  "session.reject": "write",
  "session.restart": "write",
  "session.goToChunk": "write",
  "session.replan": "write",
  "session.startQuiz": "write",
  "session.submitQuiz": "write",
  "session.skipQuiz": "write",
  "session.startManualTests": "write",
  "session.checkManualTests": "write",
  "session.skipManualTests": "write",
  "session.reexplain": "write",
  "session.decideReviewItem": "write",
  "session.answerReviewItem": "write",
  "session.saveLayout": "read",
  "session.placeFix": "write",
  "session.changeRequest": "write",
  "session.startNextPlan": "write",
  "session.saveSettings": "read",
  "session.checkModels": "read",
  "session.listModels": "read",
  "session.answerQuestion": "read",
  "session.cancel": "read",
  // Only LarkCode's own files, and it must work when chat.json, which holds the mode, is the broken one.
  "session.recover": "read",
  // Only LarkCode's own record of an interrupted step: nothing in the project or the session moves.
  "session.discardResume": "read",
};

/** `handlers`, with every `write` method refused while the project's chat is in explain mode. */
function refusedInExplainMode(root: string, handlers: SessionHandlers): SessionHandlers {
  // Iterating a record of differently typed handlers loses each one's parameter type; every handler is passed
  // through unchanged or wrapped with the same parameters, so the casts here and at the end are sound.
  const guarded: Record<string, (params: never) => Promise<unknown>> = {};
  for (const [method, handler] of Object.entries(handlers) as [SessionMethod, (params: never) => Promise<unknown>][]) {
    guarded[method] =
      EXPLAIN_MODE_ACCESS[method] === "read"
        ? handler
        : async (params) => {
            const store = new HarnessStore(root);
            if ((await store.exists()) && (await isReadOnly(store))) {
              throw new ReadOnlyModeError(readOnlyMessage(t`do that`));
            }
            return handler(params);
          };
  }
  return guarded as SessionHandlers;
}

/** A chunk commit as the History panel shows it. */
function toChunkCommitView(commit: ChunkCommit): ChunkCommitView {
  const { sha, chunkId, title, date, files, reverted } = commit;
  return { sha, chunkId, title, date, files, reverted };
}

/** One model's test result, in words for the Settings dialog. */
function toModelCheckView(result: ModelCheckResult): ModelCheckView {
  const model = `${result.ref.provider}:${result.ref.model}`;
  if (!result.ok) return { model, roles: result.roles, passed: false, details: [result.error] };
  const tokens = t`${result.usage.inputTokens ?? "?"} tokens in, ${result.usage.outputTokens ?? "?"} out`;
  const attempt = result.attempts === 1 ? t`first try` : t`attempt ${result.attempts}`;
  return {
    model,
    roles: result.roles,
    passed: true,
    details: [t`Valid output on the ${attempt} (${tokens}).`, ...result.warnings],
  };
}

const RETRY_HINT = msg("Type “next” in the chat to try again.");

/** The same for an LLD that couldn't be written after the HLD's approval. */
const RETRY_LLD_HINT = msg("Press Write the LLD to try again.");

/**
 * An action's error for the app: a step at the wrong phase says where the session is and what to do in the app, and
 * any other message loses core's CLI guidance (`larkcode ...` commands), which the app never gives.
 */
export function errorText(err: unknown): string {
  if (err instanceof PhaseError) return err.uiMessage;
  const message = err instanceof Error ? err.message : String(err);
  return withoutCliGuidance(message) || message;
}

/** Notices for the app, without core's CLI guidance (see `withoutCliGuidance`). */
function forUi(notices: readonly string[]): string[] {
  return notices.map((notice) => withoutCliGuidance(notice)).filter((notice) => notice !== "");
}

/** Says which earlier requests new work folds in, so the user sees nothing they asked for was dropped. */
function foldedNotice(pending: readonly string[]): string {
  const list = pending.map((request) => `- ${request.replace(/\s+/g, " ").trim()}`).join("\n");
  return t`This covers your earlier request${pending.length === 1 ? "" : "s"} too, which ${pending.length === 1 ? "hasn't" : "haven't"} been started yet:\n${list}`;
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

/** Whether `chunk` is something the user asked for in the chat rather than a part of a plan: a fix, or a small change. */
function isAskedFix(chunk: PlanChunk): boolean {
  return chunk.addedFix !== undefined || chunk.wholeRequest === true;
}

/** The titles of fixes that wait, for a sentence about them. */
function fixNames(fixes: readonly { title: string }[]): string {
  return fixes.map(({ title }) => `**${title}**`).join(", ");
}

/** Waits for `work`, or throws as soon as `signal` aborts; the work itself goes on. */
async function untilAborted(work: Promise<void> | undefined, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

const LAST_CHUNK = msg("That was the last chunk: the whole plan is built.");

/** What happens once the user wants a big request in the plan. */
const DRAFTING_NOTICE = msg(
  "I'm drafting what it changes in the HLD, the LLD and the chunks, in the background. I'll show you only that to review. Approved chunks stay approved.",
);

/** The chat label of each Start over choice. */
const RESTART_LABELS: Readonly<Record<RestartTarget, Message>> = {
  plan: msg("Start fresh from the LLD"),
  spec: msg("Start fresh from the HLD"),
  fresh: msg("Start a new task"),
};

/** A small change as the planner sized it up, without the request it is for. */
type SmallSize = Omit<SmallChangeRequest, "request">;

/** The step shown while each restart runs. */
const RESTART_STEPS: Readonly<Record<RestartTarget, Message>> = {
  plan: msg("Saving a checkpoint, then taking the chunks out of your files..."),
  spec: msg("Saving a checkpoint, then taking the chunks out and dropping the LLD..."),
  fresh: msg("Saving a checkpoint, then clearing the task..."),
};

/** The answers offered when the chat asks to read or run something; "always" is left out when it would save nothing. */
export const PERMISSION_ANSWERS = { once: msg("Yes, this once"), deny: msg("No") } as const;

/**
 * The question the chat asks before it reads or runs something the permissions don't allow by themselves, and the
 * answers it offers: once, each choice of always (saying what that saves for this project), or no.
 */
export function permissionQuestion(
  question: PermissionQuestion,
  context: { projectRoot: string; home: string },
): { text: string; suggestions: string[] } {
  const text = t`LarkCode wants to ${describeRequest(question.request, context)}. ${question.reason}. Allow it?`;
  // A request an ask rule covers is asked about every time, whatever is allowed.
  const always = question.rule === undefined ? question.always.map((choice) => alwaysAnswer(choice, context)) : [];
  return { text, suggestions: [textOf(PERMISSION_ANSWERS.once), ...always, textOf(PERMISSION_ANSWERS.deny)] };
}

function alwaysAnswer(choice: AlwaysAllow, context: { projectRoot: string; home: string }): string {
  if (choice.commandApproval) return t`Yes, and always allow commands that only read in this project`;
  const saved = [
    ...choice.rules.map((rule) => {
      const program = /^Bash\((\S+):\*\)$/.exec(rule)?.[1];
      return program === undefined ? `\`${rule}\`` : t`every \`${program}\` command (\`${program} *\`)`;
    }),
    ...choice.directories.map((dir) => t`the folder \`${displayPath(dir, context)}\``),
  ];
  return t`Yes, and always allow ${saved.join(t` and `)} in this project`;
}

/** What the user's answer to `permissionQuestion` means; anything typed in place of a suggestion is a no, passed on. */
export function permissionAnswer(answer: string, suggestions: readonly string[]): PermissionAnswer {
  if (answer === textOf(PERMISSION_ANSWERS.once)) return { kind: "once" };
  if (answer === textOf(PERMISSION_ANSWERS.deny) || answer.trim() === "") return { kind: "deny" };
  // "Yes, this once" comes before the choices of always.
  const suggestion = suggestions.indexOf(answer);
  return suggestion === -1 ? { kind: "deny", note: answer } : { kind: "always", choice: suggestion - 1 };
}
