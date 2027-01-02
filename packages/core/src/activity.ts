import { AsyncLocalStorage } from "node:async_hooks";
import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { ModelProvider, TextRequest, TextResponse } from "@larkcode/providers";
import type { Role } from "@larkcode/schema";

/**
 * What a long step is doing right now, for a live view: "Running `npm test`", "Reading your edits (12 files)". Steps
 * report these from deep inside core (git, check commands, model calls), so they travel through an async context
 * rather than through every function's options: a client wraps an action in `withActivity`, and everything that action
 * awaits reports to it.
 */
export interface Activity {
  /**
   * Names the sub-step. A live view shows one line per key and updates that line in place when the same key reports
   * again (a count going up, a command finishing), so keys must be unique within an action for separate lines.
   */
  key: string;
  /** One line for the user. */
  message: string;
  /** True on the sub-step's last report, when it has finished (or failed); later reports of the key are not expected. */
  done?: boolean;
  /**
   * True for a note: a sentence on what the step found or decided ("npm install fails here too, so I'm asking the
   * chunker to fix the dependency versions"), shown as text in the conversation rather than among the steps.
   */
  isNote?: boolean;
  /** Set for a note about something the user has to look at themself, which even output nobody watches must show. */
  isOpen?: boolean;
}

/** Receives activities as they happen. */
export type ActivityListener = (activity: Activity) => void;

const listeners = new AsyncLocalStorage<ActivityListener>();

/** Runs `action`, sending every activity reported while it runs (in any function it awaits) to `listener`. */
export function withActivity<T>(listener: ActivityListener, action: () => Promise<T>): Promise<T> {
  return listeners.run(listener, action);
}

/** Reports what the current step is doing to the client running it, if any is listening. */
export function reportActivity(activity: Activity): void {
  listeners.getStore()?.(activity);
}

/**
 * Says, in a sentence for the user, what the current step found or decided and what it does next, the way a person
 * narrates their work. Keep notes to the moments that matter (a failure and what is being done about it, a shortcut
 * taken); routine sub-steps are activities.
 */
export function narrate(text: string): void {
  reportActivity({ key: uniqueActivityKey("note"), message: text, done: true, isNote: true });
}

/** Narrates what LarkCode couldn't settle and leaves for the user to look at. */
export function narrateOpen(text: string): void {
  reportActivity({ key: uniqueActivityKey("note"), message: text, done: true, isNote: true, isOpen: true });
}

/** A key no other activity in this process has used, for sub-steps that each need their own line. */
export function uniqueActivityKey(prefix: string): string {
  activityCount += 1;
  return `${prefix}:${activityCount}`;
}
let activityCount = 0;

/**
 * Runs `action` as one reported sub-step: "Committing the chunk..." while it runs, then "Committing the chunk: done in
 * 3s" (or "stopped after 3s" when it throws).
 */
export async function trackActivity<T>(message: string, action: () => Promise<T>): Promise<T> {
  const key = uniqueActivityKey("step");
  const startedAt = Date.now();
  reportActivity({ key, message: `${message}...` });
  try {
    const result = await action();
    reportActivity({ key, message: t`${message}: done in ${formatDuration(Date.now() - startedAt)}`, done: true });
    return result;
  } catch (err) {
    reportActivity({
      key,
      message: t`${message}: stopped after ${formatDuration(Date.now() - startedAt)}`,
      done: true,
    });
    throw err;
  }
}

/** How often, at most, a streaming model call reports how much it has written. */
export const MODEL_ACTIVITY_INTERVAL_MS = 1_000;

/** What each role is called in progress lines. */
const ROLE_NAMES: Readonly<Record<Role, Message>> = {
  planner: msg("Planner"),
  chunker: msg("Chunker"),
  explainer: msg("Explainer"),
  reconciler: msg("Reviewer"),
  quizmaster: msg("Quizmaster"),
};

/**
 * `provider`, reporting each call as an activity: waiting for the model, then how much it has written as the reply
 * streams (at most once a second), then how long it took. Reasoning is shown by clients themselves, so it only counts
 * here as a sign of life.
 */
export function reportingCalls(provider: ModelProvider, role: Role, now: () => number = Date.now): ModelProvider {
  const who = `${textOf(ROLE_NAMES[role])} (${modelName(provider.id)})`;
  return {
    id: provider.id,
    capabilities: provider.capabilities,
    async generateText(request: TextRequest): Promise<TextResponse> {
      const key = uniqueActivityKey("model");
      const startedAt = now();
      let written = 0;
      let thought = 0;
      let reportedAt = startedAt;
      const report = (message: string) => reportActivity({ key, message });
      const progress = () => {
        const at = now();
        if (at - reportedAt < MODEL_ACTIVITY_INTERVAL_MS) return;
        reportedAt = at;
        report(
          written > 0
            ? t`${who} is writing its answer: ${formatCount(written)} characters so far`
            : t`${who} is thinking: ${formatCount(thought)} characters of reasoning so far`,
        );
      };
      report(t`Waiting for the ${who.replace(/^\w/, (c) => c.toLowerCase())}...`);
      try {
        const response = await provider.generateText({
          ...request,
          onReasoning: (delta) => {
            request.onReasoning?.(delta);
            thought += delta.length;
            progress();
          },
          onText: (delta) => {
            request.onText?.(delta);
            written += delta.length;
            progress();
          },
        });
        reportActivity({ key, message: t`${who} answered in ${formatDuration(now() - startedAt)}`, done: true });
        return response;
      } catch (err) {
        reportActivity({ key, message: t`${who} stopped after ${formatDuration(now() - startedAt)}`, done: true });
        throw err;
      }
    },
  };
}

/** The model's own name from a provider id such as "alibaba-token-plan:qwen3.8-max". */
export function modelName(providerId: string): string {
  return providerId.slice(providerId.indexOf(":") + 1) || providerId;
}

/** "950", "12,400". */
function formatCount(count: number): string {
  return count.toLocaleString("en-US");
}

/** "4s", "1m 05s". */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}
