import type { ModelProvider, TokenUsage } from "@larkcode/providers";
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

  constructor(private readonly provider: ModelProvider) {}

  /** Whether the chunk has to be finished in as few requests as possible from here on. */
  get isSpent(): boolean {
    return !this.provider.capabilities.isLocal && this.uncachedTokens > MAX_UNCACHED_LOOP_TOKENS;
  }

  add({ inputTokens = 0, cacheReadTokens = 0 }: TokenUsage): void {
    this.uncachedTokens += Math.max(0, inputTokens - cacheReadTokens);
  }

  /** Tells the user, once per chunk, why the model stops working step by step. */
  tell(): void {
    if (this.hasTold) return;
    this.hasTold = true;
    narrate(
      `This chunk has used ${formatTokens(this.uncachedTokens)} input tokens at full price, because ` +
        `${modelName(this.provider.id)}'s provider isn't reusing much of what it has already read. To save your ` +
        "tokens, I'm having the model finish in one go instead of step by step.",
    );
  }
}
