import {
  type ContextUsage,
  contextPercent,
  formatTokens,
  readContextUsage,
  readTokenUsage,
  type UsageTotals,
} from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { openStore, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

/**
 * `larkcode usage [path]`: the tokens the project's model calls have used, in all and for each role, and how full each
 * role's context window was with its latest request.
 */
export async function usageCommand(args: string[], io: Io): Promise<number> {
  const root = singlePath("usage", args, io);
  await openStore(root, io);
  const usage = await readTokenUsage(root);
  if (usage.total.calls === 0) {
    io.out(t`No model calls are logged for this project yet.`);
    return 0;
  }
  io.out(t`Tokens used since ${(usage.since ?? "").slice(0, 16).replace("T", " ")}:`);
  for (const role of usage.byRole) io.out(`  ${role.role.padEnd(11)} ${describeTotals(role)}`);
  io.out(`  ${"total".padEnd(11)} ${describeTotals(usage.total)}`);
  for (const line of describeContext(await readContextUsage(root, io.env))) io.out(line);
  return 0;
}

/** The context window section: a line for each role, and one when older chat messages are sent as a summary. */
export function describeContext({ byRole, conversation }: ContextUsage): string[] {
  if (byRole.length === 0) return [];
  const { summarizedTurns, recentTurns } = conversation;
  return [
    t`Context window, latest request of each role:`,
    ...byRole.map(
      (use) =>
        t`  ${use.role.padEnd(11)} ${use.isEstimate ? t`about ` : ""}${formatTokens(use.promptTokens)} of ${formatTokens(use.maxContext)} (${contextPercent(use)}%), ${use.model}`,
    ),
    ...(summarizedTurns === 0
      ? []
      : [t`Chat: the oldest ${summarizedTurns} of ${summarizedTurns + recentTurns} exchanges are sent as a summary.`]),
  ];
}

/** One line of the table: calls, input (with the share the prompt cache served) and output. */
export function describeTotals(totals: UsageTotals): string {
  const cached =
    totals.cacheReadTokens === 0
      ? ""
      : t` (${Math.round((totals.cacheReadTokens / totals.inputTokens) * 100)}% cached)`;
  return t`${totals.calls} call${totals.calls === 1 ? "" : "s"}, ${formatTokens(totals.inputTokens)} in${cached}, ${formatTokens(totals.outputTokens)} out`;
}
