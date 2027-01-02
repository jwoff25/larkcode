import { t } from "@larkcode/i18n";
import type { ModelProvider, StoppedThinking, TokenUsage } from "@larkcode/providers";
import { modelName, narrate } from "./activity.js";
import { formatTokens } from "./token-usage.js";

/**
 * The most full-price input one chunk may use step by step. Every step sends the whole conversation again, which is
 * cheap only while the provider's prompt cache serves the repeated part. With the cache working, large chunks with
 * their reviews stayed under about 250k; without it, one took 2.4M and used up a ChatGPT plan.
 */
export const MAX_UNCACHED_LOOP_TOKENS = 500_000;

/**
 * What writing one chunk step by step has cost so far, over all its attempts and reviews. Counts the input tokens the
 * provider's prompt cache didn't serve, on any provider that isn't on the user's own computer.
 */
export class LoopSpending {
  private uncachedTokens = 0;
  private hasTold = false;
  /** The size of the last request, and whether the cache served most of it. */
  private last = { inputTokens: 0, isCached: false };

  constructor(private readonly provider: ModelProvider) {}

  /** Whether the chunk has to be finished in as few requests as possible from here on. */
  get isSpent(): boolean {
    return !this.provider.capabilities.isLocal && this.uncachedTokens > MAX_UNCACHED_LOOP_TOKENS;
  }

  /**
   * Counts one reply, with the request that was stopped at the thinking limit before it, if any. A stopped request
   * reports no counts: where the cache works, it served what the request before had already sent.
   */
  add({ inputTokens = 0, cacheReadTokens = 0 }: TokenUsage, stopped?: StoppedThinking): void {
    if (stopped) {
      const cached = this.last.isCached ? this.last.inputTokens : 0;
      this.uncachedTokens += Math.max(0, stopped.inputTokens - cached);
    }
    this.uncachedTokens += Math.max(0, inputTokens - cacheReadTokens);
    // The request after a stopped one can't use the cache, which says nothing about whether the cache works.
    const isCached = stopped ? this.last.isCached : cacheReadTokens > inputTokens / 2;
    this.last = { inputTokens, isCached };
  }

  /** Tells the user, once per chunk, why the model stops working step by step. */
  tell(): void {
    if (this.hasTold) return;
    this.hasTold = true;
    narrate(
      t`This chunk has used ${formatTokens(this.uncachedTokens)} input tokens at full price, because ${modelName(this.provider.id)}'s provider isn't reusing much of what it has already read. To save your tokens, I'm having the model finish in one go instead of step by step.`,
    );
  }
}
