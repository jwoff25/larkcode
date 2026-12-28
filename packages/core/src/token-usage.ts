import { resolve } from "node:path";
import type { LogEvent, Role } from "@larkcode/schema";
import { HarnessStore } from "./store.js";

/** Token counts summed over some model calls. A provider that reports no count adds nothing to it. */
export interface UsageTotals {
  calls: number;
  /** Every input token, cached or not, with an estimate for requests stopped at the thinking limit. */
  inputTokens: number;
  /** The input tokens read from the provider's prompt cache, which cost a fraction of the rest. */
  cacheReadTokens: number;
  outputTokens: number;
}

/** The tokens the project's model calls used, from `log.jsonl`: in all, and for each role. */
export interface TokenUsageSummary {
  total: UsageTotals;
  /** The roles that made calls, in the order of their first call. */
  byRole: Array<UsageTotals & { role: Role }>;
  /** When the first call was logged, ISO 8601; undefined when there was none. */
  since?: string;
}

/** Adds up the `model-call` events of a log. Pure. */
export function summarizeTokenUsage(events: readonly LogEvent[]): TokenUsageSummary {
  const total = emptyTotals();
  const byRole = new Map<Role, UsageTotals>();
  let since: string | undefined;
  for (const event of events) {
    if (event.type !== "model-call") continue;
    since ??= event.ts;
    const role = byRole.get(event.role) ?? emptyTotals();
    byRole.set(event.role, role);
    for (const totals of [total, role]) {
      totals.calls += 1;
      totals.inputTokens += (event.inputTokens ?? 0) + (event.stoppedInputTokens ?? 0);
      totals.cacheReadTokens += event.cacheReadTokens ?? 0;
      totals.outputTokens += event.outputTokens ?? 0;
    }
  }
  return {
    total,
    byRole: [...byRole].map(([role, totals]) => ({ role, ...totals })),
    ...(since === undefined ? {} : { since }),
  };
}

/**
 * The tokens every model call in the project has used, as `log.jsonl` recorded them. Changes nothing.
 * @throws HarnessValidationError when the log has a bad line.
 */
export async function readTokenUsage(projectRoot: string): Promise<TokenUsageSummary> {
  return summarizeTokenUsage(await new HarnessStore(resolve(projectRoot)).readLog());
}

/** A token count for people: 950, 12.3k, 1.2M. */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${trimZero((count / 1000).toFixed(1))}k`;
  return `${trimZero((count / 1_000_000).toFixed(1))}M`;
}

function trimZero(text: string): string {
  return text.endsWith(".0") ? text.slice(0, -2) : text;
}

function emptyTotals(): UsageTotals {
  return { calls: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
}
