import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { type ModelProvider, ProviderRequestError, type TextRequest, type TextResponse } from "@larkcode/providers";
import {
  type ChatTrigger,
  type Cursor,
  MAX_RESUME_ENTRIES,
  MAX_RESUME_REASONING,
  type ResumeEntry,
} from "@larkcode/schema";
import type { CheckCache, CheckOutcome, CommandResult } from "./checks.js";
import { HarnessStore } from "./store.js";

/** Options for `ResumeJournal.open`. */
export interface ResumeJournalOptions {
  /** What started the step, saved so the app can offer to run it again. */
  trigger: ChatTrigger;
  /** The step's signal: work that was cut short by it is never saved. */
  signal: AbortSignal;
  /** Clock override for tests. */
  now?: () => Date;
}

/**
 * Saves each finished piece of a long step (every model reply, every check run and every answer to the planner's
 * questions) in `resume.json` as it finishes, so that when the step is cancelled, the app is closed or the model can't be
 * reached (a usage limit, a lost connection), running it again reuses that work instead of starting over. Each entry is keyed by a hash of exactly what was asked
 * plus how many times the step has asked it, so a rerun that asks the same things in the same order gets the same
 * answers, and anything that changed (a new spec, other check commands, another model) is asked afresh.
 *
 * One journal per step: wrap the step's providers with `provider`, pass `checks` as the step's `checkCache`, route
 * its questions through `answer`, then call `finish` when it ends. A journal that can't be written never fails the
 * step; it just stops saving.
 */
export class ResumeJournal {
  private readonly counts = new Map<string, number>();
  /** Entries this step saved or reused: they belong to it, and go when it ends without being interrupted. */
  private readonly used = new Set<string>();
  private writes: Promise<void> = Promise.resolve();
  private isBroken = false;
  /** How many saved entries this step has reused so far. */
  reusedCount = 0;

  private constructor(
    private readonly store: HarnessStore,
    private readonly entries: Map<string, ResumeEntry>,
    /** The trigger saved by an earlier interrupted step, if any. */
    private readonly earlierTrigger: ChatTrigger | undefined,
    private readonly startCursor: Cursor | undefined,
    private readonly options: ResumeJournalOptions,
  ) {}

  /** Opens the project's journal for a step, with whatever an interrupted step saved. An unreadable one is ignored. */
  static async open(projectRoot: string, options: ResumeJournalOptions): Promise<ResumeJournal> {
    const store = new HarnessStore(resolve(projectRoot));
    const saved = await store.tryReadResumeJournal().catch(() => undefined);
    const cursor = await store.readCursor().catch(() => undefined);
    return new ResumeJournal(store, new Map(Object.entries(saved?.entries ?? {})), saved?.trigger, cursor, options);
  }

  /** `provider`, answering each request this step already had answered from the journal, and saving new replies. */
  provider(provider: ModelProvider): ModelProvider {
    return {
      id: provider.id,
      capabilities: provider.capabilities,
      generateText: async (request) => {
        const key = this.keyFor("reply", replyKey(provider.id, request));
        const saved = this.reuse(key, "reply");
        if (saved) {
          if (saved.reasoning) request.onReasoning?.(saved.reasoning);
          const { text, finishReason, usage = {}, toolCalls, turn } = saved;
          return { text, finishReason, usage, warnings: [], ...(toolCalls ? { toolCalls, turn } : {}) };
        }
        let reasoning = "";
        const response: TextResponse = await provider.generateText({
          ...request,
          onReasoning: (delta) => {
            reasoning = (reasoning + delta).slice(-MAX_RESUME_REASONING);
            request.onReasoning?.(delta);
          },
        });
        this.save(key, {
          kind: "reply",
          text: response.text,
          finishReason: response.finishReason,
          usage: response.usage,
          ...(reasoning ? { reasoning } : {}),
          ...(response.toolCalls ? { toolCalls: [...response.toolCalls], turn: response.turn } : {}),
        });
        return response;
      },
    };
  }

  /** Remembers check runs (see `CheckCache`). */
  readonly checks: CheckCache = {
    remember: async (key, run) => {
      const entryKey = this.keyFor("check", key);
      const saved = this.reuse(entryKey, "check");
      if (saved) return saved.outcome as CheckOutcome;
      const outcome = await run();
      this.save(entryKey, { kind: "check", outcome });
      return outcome;
    },
    rememberCommand: async (key, run) => {
      const entryKey = this.keyFor("command", key);
      const saved = this.reuse(entryKey, "command");
      if (saved) return saved.result as CommandResult;
      const result = await run();
      this.save(entryKey, { kind: "command", result });
      return result;
    },
  };

  /**
   * The user's saved answer to a planner question this step asked before it stopped (`isSaved`), or else `ask()`'s,
   * which is saved.
   */
  async answer(
    question: string,
    suggestions: readonly string[],
    ask: () => Promise<string>,
  ): Promise<{ answer: string; isSaved: boolean }> {
    const key = this.keyFor("answer", JSON.stringify({ question, suggestions }));
    const saved = this.reuse(key, "answer");
    if (saved) return { answer: saved.answer, isSaved: true };
    const answer = await ask();
    this.save(key, { kind: "answer", answer });
    return { answer, isSaved: false };
  }

  /**
   * Ends the step, with `err` when it failed. An interrupted step (its signal aborted, or its model out of reach)
   * keeps everything for next time. Otherwise the session has either moved on, which makes every entry stale, or it
   * hasn't (a question answered, a step that failed), and only this step's own entries go, so an earlier interrupted
   * step can still be resumed.
   */
  async finish(err?: unknown): Promise<void> {
    await this.writes;
    if (this.options.signal.aborted || this.isBroken || isOutOfReach(err)) return;
    const cursor = await this.store.readCursor().catch(() => undefined);
    const hasMoved = JSON.stringify(cursor) !== JSON.stringify(this.startCursor);
    if (hasMoved) this.entries.clear();
    else for (const key of this.used) this.entries.delete(key);
    try {
      if (this.entries.size === 0) await this.store.removeResumeJournal();
      else if (this.used.size > 0) await this.write(this.earlierTrigger ?? this.options.trigger);
    } catch {
      // Stale entries are harmless: they are only reused for exactly the same request.
    }
  }

  /** The key of the next request with this content: its hash, and how many times this step has made it. */
  private keyFor(kind: ResumeEntry["kind"], content: string): string {
    const hash = createHash("sha256").update(`${kind}\n${content}`).digest("hex");
    const count = (this.counts.get(hash) ?? 0) + 1;
    this.counts.set(hash, count);
    return `${hash}#${count}`;
  }

  private reuse<K extends ResumeEntry["kind"]>(key: string, kind: K): Extract<ResumeEntry, { kind: K }> | undefined {
    const entry = this.entries.get(key);
    if (entry?.kind !== kind) return undefined;
    this.used.add(key);
    this.reusedCount += 1;
    return entry as Extract<ResumeEntry, { kind: K }>;
  }

  /** Saves a finished entry, unless the step was aborted while it ran (a reply or check cut short says nothing). */
  private save(key: string, entry: ResumeEntry): void {
    if (this.options.signal.aborted || this.isBroken) return;
    if (!this.entries.has(key) && this.entries.size >= MAX_RESUME_ENTRIES) return;
    this.entries.set(key, entry);
    this.used.add(key);
    this.writes = this.writes
      .then(() => this.write(this.options.trigger))
      .catch(() => {
        // Never fail the step over its journal; it just isn't resumable from here on.
        this.isBroken = true;
      });
  }

  private write(trigger: ChatTrigger): Promise<void> {
    const now = this.options.now ?? (() => new Date());
    return this.store.writeResumeJournal({
      trigger,
      updatedAt: now().toISOString(),
      entries: Object.fromEntries(this.entries),
    });
  }
}

/**
 * Whether a step failed because its model couldn't be reached: a usage limit, a refused key, an outage. What it had
 * finished is as good as before, unlike when the model's own answers were at fault or the API refuses the request.
 */
function isOutOfReach(err: unknown): boolean {
  if (err instanceof ProviderRequestError) return !err.isRefused;
  return err instanceof Error && isOutOfReach(err.cause);
}

/** What identifies a model request: everything sent to the model, but not the signal or the reasoning callback. */
function replyKey(providerId: string, request: TextRequest): string {
  return JSON.stringify({
    provider: providerId,
    system: request.system,
    messages: request.messages,
    json: request.json?.name ?? null,
    maxOutputTokens: request.maxOutputTokens ?? null,
    ...(request.thinking === false ? { thinking: false } : {}),
    ...(request.effort === undefined ? {} : { effort: request.effort }),
    ...(request.tools ? { tools: request.tools.map((tool) => tool.name) } : {}),
  });
}
