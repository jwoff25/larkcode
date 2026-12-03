import { resolve } from "node:path";
import {
  answerReviewItem,
  approve,
  back,
  checkManualTests,
  checkModels,
  decideReviewItem,
  EndpointTrustStore,
  endpointTrust,
  HarnessStore,
  hasProviderKey,
  initHarness,
  type KeyedEndpoint,
  LarkCodeError,
  type ModelCheckResult,
  modelCheckTargets,
  nextChunk,
  planSession,
  providerForRole,
  providerKeyName,
  reexplainChunk,
  reject,
  replan,
  saveLayout,
  saveSettings,
  skipManualTests,
  skipQuiz,
  startManualTests,
  startQuiz,
  submitQuiz,
  writeSpec,
} from "@larkcode/core";
import type { ModelProvider } from "@larkcode/providers";
import type { ActionResult, MethodHandlers, MethodName, ModelCheckView, RpcServer } from "@larkcode/rpc";
import { assertNever, DEFAULT_SETUP_MODELS, modelsForProvider, providerRegions, type Role } from "@larkcode/schema";
import { describeProgress, type ProgressEvent } from "./progress-messages.js";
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
}

/** One action at a time: what it reports back, built up as it runs. */
interface ActionContext {
  signal: AbortSignal;
  notices: string[];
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
  let running: AbortController | undefined;
  let questionCount = 0;

  const onProgress = (event: ProgressEvent): void => {
    const message = describeProgress(event);
    if (message) notify("session.progress", { message });
  };

  const trust = endpointTrust(new EndpointTrustStore(options.trustFile), options.confirmEndpoint);
  const providers = async (): Promise<(role: Role) => ModelProvider> => {
    if (options.providerFor) return options.providerFor;
    const config = await new HarnessStore(root).readConfig();
    const environment = await env();
    return (role) => providerForRole(config, role, { env: environment, trust });
  };

  const ask = (signal: AbortSignal) => (question: string) =>
    new Promise<string>((resolveAnswer, rejectAnswer) => {
      questionCount += 1;
      const questionId = `q${questionCount}`;
      const onAbort = () => {
        questions.delete(questionId);
        rejectAnswer(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      questions.set(questionId, (answer) => {
        signal.removeEventListener("abort", onAbort);
        resolveAnswer(answer);
      });
      notify("session.question", { questionId, question });
    });

  /** Runs `action` as the only action in progress and returns its notices with the session afterwards. */
  const run = async (action: (ctx: ActionContext) => Promise<void>): Promise<ActionResult> => {
    const ctx = await exclusive(async (signal) => {
      const context: ActionContext = { signal, notices: [] };
      await action(context);
      return context;
    });
    return { notices: ctx.notices, view: await readSessionView(root) };
  };

  /** Runs `action` as the only action in progress, with a signal that `session.cancel` aborts. */
  async function exclusive<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (running) {
      throw new LarkCodeError("LarkCode is still working on the last step. Wait for it to finish, or cancel it.");
    }
    const controller = new AbortController();
    running = controller;
    try {
      return await action(controller.signal);
    } catch (err) {
      if (controller.signal.aborted) throw new LarkCodeError("Cancelled.", { cause: err });
      throw err;
    } finally {
      running = undefined;
      questions.clear();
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
    });
    for (const chunk of result.skipped) {
      ctx.notices.push(`Skipped chunk ${chunk.id} (${chunk.title}): your code already does it.`);
    }
    if (result.done) {
      ctx.notices.push("Every remaining chunk was already in your code: the whole plan is built.");
    }
  };

  const runReplan = async (ctx: ActionContext, feedback: string | undefined): Promise<void> => {
    const result = await replan(root, {
      providerFor: await providers(),
      env: await env(),
      feedback,
      onProgress,
      signal: ctx.signal,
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
        ctx.notices.push(`Approved chunk ${result.chunkId}.`);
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

  const handlers: SessionHandlers = {
    "session.getView": () => readSessionView(root),
    "session.init": ({ mode, provider, region }) =>
      run(async (ctx) => {
        if (provider && region === "china" && !providerRegions(provider).includes("china")) {
          throw new LarkCodeError(`${provider} has no mainland-China endpoint; leave the region as global.`);
        }
        const models = provider ? modelsForProvider(provider, undefined, region) : undefined;
        // Read the keys first: a broken keys file should stop setup before anything is written.
        const environment = await env();
        const result = await initHarness(root, { mode, models, signal: ctx.signal });
        if (result.createdRepo) ctx.notices.push("Created a git repository for the project.");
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
      run(async (ctx) => {
        const source =
          "request" in params
            ? { kind: "request" as const, request: params.request }
            : { kind: "feedback" as const, feedback: params.feedback };
        notify("session.progress", {
          message: source.kind === "request" ? "Asking the planner about your request..." : "Revising the spec...",
        });
        const result = await writeSpec(root, source, {
          providerFor: await providers(),
          ask: ask(ctx.signal),
          signal: ctx.signal,
        });
        ctx.notices.push(`Wrote the spec: ${result.draft.title}. Read it in the Spec panel, then approve it.`);
      }),
    "session.approve": () => run(approveAction),
    "session.plan": ({ feedback }) =>
      run(async (ctx) => {
        const result = await planSession(root, {
          providerFor: await providers(),
          env: await env(),
          feedback,
          onProgress,
          signal: ctx.signal,
        });
        ctx.notices.push(`Wrote the plan: ${result.plan.chunks.length} chunks. Look it over, then approve it.`);
      }),
    "session.next": () => run(presentNext),
    "session.back": ({ discardEdits }) =>
      run(async (ctx) => {
        const result = await back(root, { discardEdits, signal: ctx.signal });
        if (result.leftReview) ctx.notices.push("Left the review of your edits; your files are as they were.");
        if (result.undone) {
          ctx.notices.push(
            `Took chunk ${result.undone.chunkId} out of your files (${result.undone.files.join(", ")}).`,
          );
        }
        ctx.notices.push(
          result.reopened
            ? `Chunk ${result.reopened.id} (${result.reopened.title}) is waiting for your decision again.`
            : "Back at the plan, before the first chunk.",
        );
      }),
    "session.reject": ({ reason, discardEdits }) =>
      run(async (ctx) => {
        const result = await reject(root, { reason, discardEdits, signal: ctx.signal });
        if (result.rejected === "replan") {
          ctx.notices.push("Kept the old plan. Later chunks will be rewritten to fit your code as they come.");
          if (result.nextChunk) return followUp(ctx, "Your decision is saved.", () => presentNext(ctx));
          ctx.notices.push(LAST_CHUNK);
          return;
        }
        ctx.notices.push(`Rejected chunk ${result.chunkId} and took it out of your files.`);
        return followUp(ctx, "Your rejection is saved.", () => presentNext(ctx));
      }),
    "session.replan": ({ feedback }) => run((ctx) => runReplan(ctx, feedback)),
    "session.startQuiz": () =>
      run(async (ctx) => {
        const state = await startQuiz(root, { providerFor: await providers(), onProgress, signal: ctx.signal });
        if (state.isNew) ctx.notices.push("Answer the questions in the Quiz panel.");
      }),
    "session.submitQuiz": ({ answers }) =>
      run(async (ctx) => {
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
      run(async (ctx) => {
        await skipQuiz(root, { signal: ctx.signal });
        ctx.notices.push("Skipped the quiz.");
      }),
    "session.startManualTests": () =>
      run(async (ctx) => {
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
      run(async () => {
        await checkManualTests(root, { numbers, checked });
      }),
    "session.skipManualTests": () =>
      run(async (ctx) => {
        await skipManualTests(root, { signal: ctx.signal });
        ctx.notices.push("Skipped the manual tests.");
      }),
    "session.reexplain": ({ focus }) =>
      run(async (ctx) => {
        notify("session.progress", { message: "Explaining the chunk again, another way..." });
        await reexplainChunk(root, { providerFor: await providers(), focus, signal: ctx.signal });
        ctx.notices.push("Explained the chunk again: see the Description panel.");
      }),
    "session.decideReviewItem": ({ item, decision }) =>
      run(async (ctx) => {
        await decideReviewItem(root, item, decision, { signal: ctx.signal });
        ctx.notices.push(
          decision === "accept" ? `Applied item ${item} to your files.` : `Kept your code for item ${item}.`,
        );
      }),
    "session.answerReviewItem": ({ item, category }) =>
      run(async (ctx) => {
        await answerReviewItem(root, item, category, {
          providerFor: await providers(),
          env: await env(),
          onProgress,
          signal: ctx.signal,
        });
        ctx.notices.push(`Recorded your answer for item ${item}.`);
      }),
    "session.saveLayout": ({ layout }) =>
      run(async (ctx) => {
        await saveLayout(root, layout);
        ctx.notices.push(
          layout.preset === "custom"
            ? "Saved this layout to the project's .harness/config.json."
            : `Saved the ${layout.preset} layout as the project's layout.`,
        );
      }),
    "session.saveSettings": ({ settings }) =>
      run(async (ctx) => {
        const { changes } = await saveSettings(root, settings);
        ctx.notices.push(
          changes.length === 0
            ? "Nothing changed in the settings."
            : `Saved the settings to the project's .harness/config.json. ${changes.join(". ")}.`,
        );
      }),
    "session.checkModels": () =>
      exclusive(async (signal) => {
        const store = new HarnessStore(root);
        if (!(await store.exists())) throw new LarkCodeError(`No .harness/ in ${root}. Set LarkCode up first.`);
        const targets = modelCheckTargets(await store.readConfig());
        if (targets.length === 0) {
          throw new LarkCodeError("No models are set yet. Choose one for each role, save, then test them.");
        }
        notify("session.progress", {
          message: `Testing ${targets.length} model${targets.length === 1 ? "" : "s"} with a sample planner prompt...`,
        });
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
      running?.abort();
      return null;
    },
  };

  return { handlers, dispose: () => running?.abort() };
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

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}
const LAST_CHUNK = "That was the last chunk: the whole plan is built.";
