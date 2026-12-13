import { resolve } from "node:path";
import {
  answerReviewItem,
  approve,
  back,
  CHAT_IDLE_PHASES,
  ChatTurnBuilder,
  checkManualTests,
  checkModels,
  decideReviewItem,
  EndpointTrustStore,
  endpointTrust,
  explainMessage,
  gitignoreMessage,
  HarnessStore,
  hasProviderKey,
  initHarness,
  isReadOnly,
  type KeyedEndpoint,
  LarkCodeError,
  listBrowsableFiles,
  type ModelCheckResult,
  modelCheckTargets,
  nextChunk,
  planSession,
  providerForRole,
  providerKeyName,
  ReadOnlyModeError,
  ResumeJournal,
  readBrowsableFile,
  readOnlyMessage,
  recordChatTurn,
  reexplainChunk,
  reject,
  replan,
  resolveSuggestedAnswer,
  saveLayout,
  saveSettings,
  setChatMode,
  skipManualTests,
  skipQuiz,
  startManualTests,
  startNewTask,
  startQuickChange,
  startQuiz,
  submitQuiz,
  takeChatOffer,
  triageMessage,
  writeSpec,
} from "@larkcode/core";
import type { ModelProvider } from "@larkcode/providers";
import type { ActionResult, MethodHandlers, MethodName, ModelCheckView, RpcServer } from "@larkcode/rpc";
import {
  assertNever,
  type ChatMode,
  type ChatTrigger,
  chunkName,
  DEFAULT_SETUP_MODELS,
  modelsForProvider,
  providerRegions,
  type Role,
} from "@larkcode/schema";
import { describeProgress, isWarningEvent, type ProgressEvent } from "./progress-messages.js";
import { readSessionView } from "./session-view.js";

/** The `session.*` methods of the RPC contract. */
export type SessionMethod = Extract<MethodName, `session.${string}`>;
export type SessionHandlers = MethodHandlers<SessionMethod>;

/** Options for `createSessionService`. */
export interface SessionServiceOptions {
  projectRoot: string;
  /** Sends progress and questions to the client. */
  notify: RpcServer["notify"];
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
  /** The chat turn the action is recorded as; undefined for actions the chat doesn't show (settings, layout). */
  turn: ChatTurnBuilder | undefined;
  /** Saves the action's finished work so it can be resumed if it is interrupted; undefined when it isn't saved. */
  journal: ResumeJournal | undefined;
}

/** A short name for the step `trigger` started, such as "Write the plan" or "Your message: Add a --verbose flag". */
export function stepLabel(trigger: ChatTrigger): string {
  if (trigger.type === "action") return trigger.label;
  const text = trigger.text.replace(/\s+/g, " ").trim();
  return `Your message: ${text.length > 60 ? `${text.slice(0, 59)}…` : text}`;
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

  const onProgress = (event: ProgressEvent): void => {
    const message = describeProgress(event);
    if (message) progress(message);
    // A warning is worth a line in the reply, not just a step.
    if (isWarningEvent(event)) notices?.push(event.message);
  };

  /** Passes a model's streamed reasoning on to the client and the chat turn; each call starts a new block. */
  const showingReasoning = (provider: ModelProvider): ModelProvider => ({
    id: provider.id,
    capabilities: provider.capabilities,
    generateText: (request) => {
      turn?.breakReasoning();
      return provider.generateText({
        ...request,
        onReasoning: (delta) => {
          request.onReasoning?.(delta);
          reasoning(delta);
        },
      });
    },
  });

  const trust = endpointTrust(new EndpointTrustStore(options.trustFile), options.confirmEndpoint);
  /** The model for each role, answering from the resume journal what the action already asked before it stopped. */
  const providers = async (): Promise<(role: Role) => ModelProvider> => {
    const current = journal;
    const journaled = (provider: ModelProvider) => showingReasoning(current ? current.provider(provider) : provider);
    if (options.providerFor) {
      const providerFor = options.providerFor;
      return (role) => journaled(providerFor(role));
    }
    const config = await new HarnessStore(root).readConfig();
    const environment = await env();
    return (role) => journaled(providerForRole(config, role, { env: environment, trust }));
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
          turn?.addStep("answer", saved.answer || "(no answer)");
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
        turn?.addStep("answer", answer || "(no answer)");
        resolveAnswer(answer);
      });
      notify("session.question", { questionId, question, suggestions: [...suggestions] });
    });

  /**
   * Runs `action` as the only action in progress and returns its notices with the session afterwards. With a
   * `trigger`, the action is recorded in the chat as one turn: its steps, the models' reasoning, and its notices (or
   * its error) as the reply.
   */
  const run = async (
    trigger: ChatTrigger | undefined,
    action: (ctx: ActionContext) => Promise<void>,
  ): Promise<ActionResult> => {
    const ctx = await exclusive(trigger ? stepLabel(trigger) : "Saving your changes", async (signal) => {
      // Explain mode changes nothing in the project, so it saves nothing to resume either.
      const isJournaled = trigger !== undefined && !(trigger.type === "message" && trigger.mode === "explain");
      const context: ActionContext = {
        signal,
        notices: [],
        turn: trigger && new ChatTurnBuilder(trigger, new Date()),
        journal: isJournaled ? await ResumeJournal.open(root, { trigger, signal }) : undefined,
      };
      turn = context.turn;
      journal = context.journal;
      notices = context.notices;
      try {
        await action(context);
      } catch (err) {
        await context.journal?.finish();
        if (context.turn) {
          context.turn.addReply(...context.notices, signal.aborted ? "Cancelled." : errorText(err));
          await record(context.turn, signal.aborted ? "cancelled" : "failed");
        }
        throw err;
      } finally {
        turn = undefined;
        journal = undefined;
        notices = undefined;
      }
      await context.journal?.finish();
      if (context.turn) {
        context.turn.addReply(...context.notices);
        await record(context.turn, "done");
      }
      return context;
    });
    return { notices: ctx.notices, view: await readSessionView(root) };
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

  /** Runs `action` as the only action in progress, with a signal that `session.cancel` aborts. */
  async function exclusive<T>(label: string, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (running) {
      throw new LarkCodeError("LarkCode is still working on the last step. Wait for it to finish, or cancel it.");
    }
    const controller = new AbortController();
    let markStopped = () => {};
    running = { controller, label, stopped: new Promise((resolveStopped) => (markStopped = resolveStopped)) };
    try {
      return await action(controller.signal);
    } catch (err) {
      if (controller.signal.aborted) throw new LarkCodeError("Cancelled.", { cause: err });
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
  const followUp = async (ctx: ActionContext, saved: string, step: () => Promise<void>): Promise<void> => {
    try {
      await step();
    } catch (err) {
      if (ctx.signal.aborted) {
        ctx.notices.push(`Cancelled. ${saved}`);
        return;
      }
      if (!(err instanceof LarkCodeError)) throw err;
      ctx.notices.push(err.message, `${saved} ${RETRY_HINT}`);
    }
  };

  const presentNext = async (ctx: ActionContext): Promise<void> => {
    const result = await nextChunk(root, {
      providerFor: await providers(),
      env: await env(),
      onProgress,
      signal: ctx.signal,
      checkCache: ctx.journal?.checks,
    });
    for (const chunk of result.skipped) {
      ctx.notices.push(`Skipped **${chunk.title}**: your code already does it.`);
    }
    if (result.done) {
      ctx.notices.push("Every remaining chunk was already in your code: the whole plan is built.");
      return;
    }
    if (result.isNew) {
      ctx.notices.push(
        `**${result.planChunk.title}** (${result.position} of ${result.total}) is in your files. ` +
          "Review it in the Changes panel, then approve it, reject it or go back.",
      );
    }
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
      ctx.notices.push("LarkCode proposes changes to the rest of the plan. Look them over in the Plan panel.");
      return;
    }
    ctx.notices.push("No later chunk depends on the change, so the plan stays as it is.");
    if (result.nextChunk) await presentNext(ctx);
    else ctx.notices.push(LAST_CHUNK);
  };

  const approveAction = async (ctx: ActionContext): Promise<void> => {
    const result = await approve(root, {
      signal: ctx.signal,
      reconcile: { providerFor: await providers(), env: await env(), onProgress },
    });
    switch (result.approved) {
      case "spec":
        ctx.notices.push("Approved the spec. Next, LarkCode writes the hidden answer key and the chunk plan.");
        return;
      case "plan":
        ctx.notices.push(`Approved the plan (${result.chunkCount} chunks).`);
        return followUp(ctx, "Your approval is saved.", () => presentNext(ctx));
      case "review-pending":
        ctx.notices.push("LarkCode reviewed your edits and needs you: see the Review panel.");
        return;
      case "chunk":
        ctx.notices.push(`Approved **${await chunkTitle(result.chunkId)}**.`);
        if (result.notesWarning) ctx.notices.push(result.notesWarning);
        if (result.hasEdits) ctx.notices.push("Your own changes are kept, and later chunks build on them.");
        if (result.replanning) return followUp(ctx, "Your approval is saved.", () => runReplan(ctx, undefined));
        if (result.nextChunk) return followUp(ctx, "Your approval is saved.", () => presentNext(ctx));
        ctx.notices.push(LAST_CHUNK);
        return;
      case "replan":
        ctx.notices.push("Updated the plan.");
        if (result.nextChunk) return followUp(ctx, "Your approval is saved.", () => presentNext(ctx));
        ctx.notices.push(LAST_CHUNK);
        return;
      default:
        return assertNever(result);
    }
  };

  /** Writes a full spec for `request`, with the planner's clarifying questions, for the user to review. */
  const writeFullSpec = async (ctx: ActionContext, request: string): Promise<void> => {
    progress("Asking the planner about your request...");
    const result = await writeSpec(
      root,
      { kind: "request", request },
      { providerFor: await providers(), ask: ask(ctx.signal), signal: ctx.signal },
    );
    ctx.notices.push(
      `Wrote the spec: **${result.draft.title}**. Read it in the Spec panel, then approve it, or tell me what to change.`,
    );
  };

  const reviseSpec = async (ctx: ActionContext, feedback: string): Promise<void> => {
    progress("Revising the spec...");
    const result = await writeSpec(
      root,
      { kind: "feedback", feedback },
      { providerFor: await providers(), ask: ask(ctx.signal), signal: ctx.signal },
    );
    ctx.notices.push(`Revised the spec: **${result.draft.title}**. Approve it when it looks right.`);
  };

  const writePlan = async (ctx: ActionContext, feedback: string | undefined): Promise<void> => {
    const result = await planSession(root, {
      providerFor: await providers(),
      env: await env(),
      feedback,
      onProgress,
      signal: ctx.signal,
      checkCache: ctx.journal?.checks,
    });
    const count = result.plan.chunks.length;
    ctx.notices.push(
      `${feedback === undefined ? "Wrote" : "Revised"} the plan: ${count} chunk${count === 1 ? "" : "s"}. Look it over in the Plan panel, then approve it.`,
    );
  };

  /** Does a small request as a quick change: plans it in a few chunks and shows the first one. */
  const quickChange = async (ctx: ActionContext, request: string): Promise<void> => {
    const result = await startQuickChange(root, request, {
      providerFor: await providers(),
      env: await env(),
      onProgress,
      signal: ctx.signal,
      checkCache: ctx.journal?.checks,
    });
    const count = result.chunkCount;
    ctx.notices.push(`Planned **${result.title}** in ${count} chunk${count === 1 ? "" : "s"}.`);
    return followUp(ctx, "The plan is saved.", () => presentNext(ctx));
  };

  /**
   * Answers a message in explain mode: the explainer explains, and its notes on the code are saved as margin notes.
   * Nothing else changes.
   */
  const explainChat = async (ctx: ActionContext, message: string): Promise<void> => {
    if (ctx.turn) ctx.turn.route = "explain";
    progress("Reading the project, the spec and the conversation...");
    const { answer, notes } = await explainMessage(root, message, {
      providerFor: await providers(),
      signal: ctx.signal,
    });
    ctx.turn?.addReply(answer.reply);
    const count = notes.saved.length;
    if (count === 0) return;
    const files = [...new Set(notes.saved.map((note) => `\`${note.file}\``))].join(", ");
    progress(`Saved ${count} margin note${count === 1 ? "" : "s"} on ${files}`);
    ctx.notices.push(
      `Saved ${count} margin note${count === 1 ? "" : "s"} on ${files}. They stay beside the code in the Code panel until it changes.`,
    );
  };

  /** The mode a message is handled in: explain whenever the chat is saved in explain mode, whatever the client says. */
  const effectiveMode = async (mode: ChatMode): Promise<ChatMode> =>
    mode === "explain" || (await isReadOnly(new HarnessStore(root))) ? "explain" : mode;

  /**
   * Handles a chat message. In explain mode it is only explained. While a spec or plan is under review it is
   * feedback on it. Otherwise the planner reads
   * it: a question is answered; when idle, a change is done as a quick change or gets a full spec (plan mode, or
   * when the user takes the offer of a full plan that a big request gets in code mode).
   */
  const chat = async (ctx: ActionContext, message: string, mode: ChatMode): Promise<void> => {
    if (mode === "explain") return explainChat(ctx, message);
    const { phase } = await new HarnessStore(root).readCursor();
    const setRoute = (route: NonNullable<ChatTurnBuilder["route"]>) => {
      if (ctx.turn) ctx.turn.route = route;
    };
    if (phase === "SPEC_REVIEW" || phase === "PLAN_REVIEW" || phase === "REPLAN_REVIEW") {
      setRoute("feedback");
      if (phase === "SPEC_REVIEW") return reviseSpec(ctx, message);
      if (phase === "PLAN_REVIEW") return writePlan(ctx, message);
      return runReplan(ctx, message);
    }

    progress("Reading the project and the conversation...");
    const providerFor = await providers();
    const { triage, route } = await triageMessage(root, message, mode, { providerFor, signal: ctx.signal });
    ctx.turn?.breakReasoning();
    reasoning(triage.assessment);
    ctx.turn?.addReply(triage.reply);
    if (route === "answer") return setRoute("answer");
    if (mode === "code" && route === "plan") {
      setRoute("offer");
      if (ctx.turn) ctx.turn.offer = { request: message, status: "open" };
      ctx.notices.push(
        "This is bigger than a quick change. Want me to draft a full plan? I'll write a spec for you to review first, then split the work into small chunks.",
      );
      return;
    }
    await startNewTask(root, { signal: ctx.signal });
    if (mode === "plan") {
      setRoute("plan");
      return writeFullSpec(ctx, message);
    }
    setRoute("quick");
    return quickChange(ctx, message);
  };

  /** @throws LarkCodeError while a task is under way, when new work can't start. */
  const requireIdle = async (): Promise<void> => {
    const { phase } = await new HarnessStore(root).readCursor();
    if (!CHAT_IDLE_PHASES.includes(phase)) {
      throw new LarkCodeError("Finish the current task first: approve or reject its remaining chunks.");
    }
  };

  /** What to call a chunk in notices and labels: its title, which says what it is for. */
  const chunkTitle = async (id: string): Promise<string> =>
    chunkName(await new HarnessStore(root).readPlan().catch(() => ({ chunks: [] })), id);

  /** The chat label of the Approve button in the current phase. */
  const approveLabel = async (): Promise<string> => {
    const cursor = await new HarnessStore(root).readCursor().catch(() => undefined);
    switch (cursor?.phase) {
      case "SPEC_REVIEW":
        return "Approve spec";
      case "PLAN_REVIEW":
        return "Approve plan";
      case "REPLAN_REVIEW":
        return "Take the new plan";
      default:
        return cursor?.chunkId ? `Approve "${await chunkTitle(cursor.chunkId)}"` : "Approve";
    }
  };

  const rejectLabel = async (reason: string | undefined): Promise<string> => {
    const cursor = await new HarnessStore(root).readCursor().catch(() => undefined);
    if (cursor?.phase === "REPLAN_REVIEW") return "Keep the old plan";
    return reason ? `Reject: ${reason}` : "Reject";
  };

  const handlers: SessionHandlers = {
    "session.getView": () => readSessionView(root),
    "session.init": ({ mode, provider, region }) =>
      run(undefined, async (ctx) => {
        if (provider && region === "china" && !providerRegions(provider).includes("china")) {
          throw new LarkCodeError(`${provider} has no mainland-China endpoint; leave the region as global.`);
        }
        const models = provider ? modelsForProvider(provider, undefined, region) : undefined;
        // Read the keys first: a broken keys file should stop setup before anything is written.
        const environment = await env();
        const result = await initHarness(root, { mode, models, signal: ctx.signal });
        if (result.createdRepo) ctx.notices.push("Created a git repository for the project.");
        const gitignoreNote = gitignoreMessage(result.gitignore);
        if (gitignoreNote) ctx.notices.push(gitignoreNote);
        ctx.notices.push(`Set up LarkCode in this project (mode: ${result.config.mode}).`);
        if (!provider) {
          ctx.notices.push("Choose a model for each role in Settings… before you ask for a spec.");
          return;
        }
        ctx.notices.push(`Every role uses ${provider}:${DEFAULT_SETUP_MODELS[provider]}; change models in Settings….`);
        const keyName = providerKeyName(provider);
        if (keyName && !hasProviderKey(provider, environment)) {
          ctx.notices.push(`Add your ${keyName} under API keys… before you ask for a spec.`);
        }
      }),
    "session.writeSpec": (params) =>
      "request" in params
        ? run({ type: "message", text: params.request, mode: "plan" }, (ctx) => writeFullSpec(ctx, params.request))
        : run({ type: "message", text: params.feedback, mode: "plan" }, (ctx) => reviseSpec(ctx, params.feedback)),
    "session.chat": async ({ message, mode }) => {
      const effective = await effectiveMode(mode);
      return run({ type: "message", text: message, mode: effective }, (ctx) => chat(ctx, message, effective));
    },
    "session.setChatMode": ({ mode }) =>
      run(undefined, async (ctx) => {
        await setChatMode(new HarnessStore(root), mode);
        if (mode === "explain") {
          ctx.notices.push("Explain mode: LarkCode only explains, and changes nothing until you switch back.");
        }
      }),
    "session.listFiles": () => listBrowsableFiles(root),
    "session.readFile": ({ path }) => readBrowsableFile(root, path),
    "session.takeOffer": ({ turnId, choice }) =>
      act(choice === "plan" ? "Draft a full plan" : "Do it as a quick change", async (ctx) => {
        await requireIdle();
        const request = await takeChatOffer(root, turnId, choice);
        await startNewTask(root, { signal: ctx.signal });
        if (ctx.turn) ctx.turn.route = choice;
        return choice === "plan" ? writeFullSpec(ctx, request) : quickChange(ctx, request);
      }),
    "session.approve": async () => act(await approveLabel(), approveAction),
    "session.plan": ({ feedback }) =>
      feedback === undefined
        ? act("Write the plan", (ctx) => writePlan(ctx, undefined))
        : run({ type: "message", text: feedback, mode: "plan" }, (ctx) => writePlan(ctx, feedback)),
    "session.next": () => act("Next chunk", presentNext),
    "session.back": ({ discardEdits }) =>
      act(discardEdits ? "Back, discarding my edits" : "Back", async (ctx) => {
        const result = await back(root, { discardEdits, signal: ctx.signal });
        if (result.leftReview) ctx.notices.push("Left the review of your edits; your files are as they were.");
        if (result.undone) {
          ctx.notices.push(
            `Took **${await chunkTitle(result.undone.chunkId)}** out of your files (${result.undone.files.join(", ")}).`,
          );
        }
        ctx.notices.push(
          result.reopened
            ? `**${result.reopened.title}** is waiting for your decision again.`
            : "Back at the plan, before the first chunk.",
        );
      }),
    "session.reject": async ({ reason, discardEdits }) =>
      act(await rejectLabel(reason), async (ctx) => {
        const result = await reject(root, { reason, discardEdits, signal: ctx.signal });
        if (result.rejected === "replan") {
          ctx.notices.push("Kept the old plan. Later chunks will be rewritten to fit your code as they come.");
          if (result.nextChunk) return followUp(ctx, "Your decision is saved.", () => presentNext(ctx));
          ctx.notices.push(LAST_CHUNK);
          return;
        }
        ctx.notices.push(`Rejected **${await chunkTitle(result.chunkId)}** and took it out of your files.`);
        return followUp(ctx, "Your rejection is saved.", () => presentNext(ctx));
      }),
    "session.replan": ({ feedback }) =>
      feedback === undefined
        ? act("Update the plan", (ctx) => runReplan(ctx, undefined))
        : run({ type: "message", text: feedback, mode: "plan" }, (ctx) => runReplan(ctx, feedback)),
    "session.startQuiz": () =>
      act("Take the quiz", async (ctx) => {
        const state = await startQuiz(root, { providerFor: await providers(), onProgress, signal: ctx.signal });
        if (state.isNew) ctx.notices.push("Answer the questions in the Quiz panel.");
      }),
    "session.submitQuiz": ({ answers }) =>
      act("Submit quiz answers", async (ctx) => {
        const { result } = await submitQuiz(root, answers, {
          providerFor: await providers(),
          onProgress,
          signal: ctx.signal,
        });
        ctx.notices.push(
          result.passed
            ? `You passed the quiz (${percent(result.score)}). Approve the chunk when you're ready.`
            : `Not passed yet: ${percent(result.score)}, and ${percent(result.passThreshold)} passes. Ask for new questions in the Quiz panel.`,
        );
      }),
    "session.skipQuiz": () =>
      act("Skip the quiz", async (ctx) => {
        await skipQuiz(root, { signal: ctx.signal });
        ctx.notices.push("Skipped the quiz.");
      }),
    "session.startManualTests": () =>
      act("Get manual tests", async (ctx) => {
        const { manualTests, isNew } = await startManualTests(root, {
          providerFor: await providers(),
          onProgress,
          signal: ctx.signal,
        });
        if (!isNew) return;
        ctx.notices.push(
          manualTests.tests.length === 0
            ? "Nothing to test by hand in this chunk yet: approve it when you're ready."
            : "Try each test in the Manual tests panel and check it off when it works.",
        );
      }),
    "session.checkManualTests": ({ numbers, checked }) =>
      run(undefined, async () => {
        await checkManualTests(root, { numbers, checked });
      }),
    "session.skipManualTests": () =>
      act("Skip manual tests", async (ctx) => {
        await skipManualTests(root, { signal: ctx.signal });
        ctx.notices.push("Skipped the manual tests.");
      }),
    "session.reexplain": ({ focus }) =>
      act(focus ? `Re-explain: ${focus}` : "Re-explain", async (ctx) => {
        progress("Explaining the chunk again, another way...");
        await reexplainChunk(root, { providerFor: await providers(), focus, signal: ctx.signal });
        ctx.notices.push("Explained the chunk again: see the Description panel.");
      }),
    "session.decideReviewItem": ({ item, decision }) =>
      act(decision === "accept" ? `Accept item ${item}` : `Keep my code for item ${item}`, async (ctx) => {
        await decideReviewItem(root, item, decision, { signal: ctx.signal });
        ctx.notices.push(
          decision === "accept" ? `Applied item ${item} to your files.` : `Kept your code for item ${item}.`,
        );
      }),
    "session.answerReviewItem": ({ item, category }) =>
      act(`Answer item ${item}`, async (ctx) => {
        await answerReviewItem(root, item, category, {
          providerFor: await providers(),
          env: await env(),
          onProgress,
          signal: ctx.signal,
        });
        ctx.notices.push(`Recorded your answer for item ${item}.`);
      }),
    "session.saveLayout": ({ layout }) =>
      run(undefined, async (ctx) => {
        await saveLayout(root, layout);
        ctx.notices.push(
          layout.preset === "custom"
            ? "Saved this layout to the project's .harness/config.json."
            : `Saved the ${layout.preset} layout as the project's layout.`,
        );
      }),
    "session.saveSettings": ({ settings }) =>
      run(undefined, async (ctx) => {
        const { changes } = await saveSettings(root, settings);
        ctx.notices.push(
          changes.length === 0
            ? "Nothing changed in the settings."
            : `Saved the settings to the project's .harness/config.json. ${changes.join(". ")}.`,
        );
      }),
    "session.checkModels": () =>
      exclusive("Testing the models", async (signal) => {
        const store = new HarnessStore(root);
        if (!(await store.exists())) throw new LarkCodeError(`No .harness/ in ${root}. Set LarkCode up first.`);
        const targets = modelCheckTargets(await store.readConfig());
        if (targets.length === 0) {
          throw new LarkCodeError("No models are set yet. Choose one for each role, save, then test them.");
        }
        progress(`Testing ${targets.length} model${targets.length === 1 ? "" : "s"} with a sample planner prompt...`);
        const results = await checkModels(targets, { env: await env(), fetch: options.fetch, trust, signal });
        return results.map(toModelCheckView);
      }),
    "session.answerQuestion": async ({ questionId, answer }) => {
      const resolveAnswer = questions.get(questionId);
      if (!resolveAnswer) throw new LarkCodeError("That question is no longer waiting for an answer.");
      questions.delete(questionId);
      resolveAnswer(answer);
      return null;
    },
    "session.cancel": async () => {
      running?.controller.abort();
      return null;
    },
    "session.discardResume": () =>
      run(undefined, async (ctx) => {
        await new HarnessStore(root).removeResumeJournal();
        ctx.notices.push("Discarded the saved work. Running the step again starts from scratch.");
      }),
  };

  return {
    handlers: refusedInExplainMode(root, handlers),
    dispose: () => running?.controller.abort(),
    busyWith: () => running?.label,
    stop: async () => {
      const current = running;
      current?.controller.abort();
      await current?.stopped;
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
  "session.listFiles": "read",
  "session.readFile": "read",
  "session.takeOffer": "write",
  "session.approve": "write",
  "session.plan": "write",
  "session.next": "write",
  "session.back": "write",
  "session.reject": "write",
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
  "session.saveSettings": "read",
  "session.checkModels": "read",
  "session.answerQuestion": "read",
  "session.cancel": "read",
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
              throw new ReadOnlyModeError(readOnlyMessage("do that"));
            }
            return handler(params);
          };
  }
  return guarded as SessionHandlers;
}

/** One model's test result, in words for the Settings dialog. */
function toModelCheckView(result: ModelCheckResult): ModelCheckView {
  const model = `${result.ref.provider}:${result.ref.model}`;
  if (!result.ok) return { model, roles: result.roles, passed: false, details: [result.error] };
  const tokens = `${result.usage.inputTokens ?? "?"} tokens in, ${result.usage.outputTokens ?? "?"} out`;
  const attempt = result.attempts === 1 ? "first try" : `attempt ${result.attempts}`;
  return {
    model,
    roles: result.roles,
    passed: true,
    details: [`Valid output on the ${attempt} (${tokens}).`, ...result.warnings],
  };
}

const RETRY_HINT = "Use Next to try again.";

/** An action's error as one line for the chat. */
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}
const LAST_CHUNK = "That was the last chunk: the whole plan is built.";
