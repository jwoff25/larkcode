import { formatTokens, readTokenUsage, type UsageTotals } from "@larkcode/core";
import { openStore, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

/** `larkcode usage [path]`: the tokens the project's model calls have used, in all and for each role. */
export async function usageCommand(args: string[], io: Io): Promise<number> {
  const root = singlePath("usage", args, io);
  await openStore(root);
  const usage = await readTokenUsage(root);
  if (usage.total.calls === 0) {
    io.out("No model calls are logged for this project yet.");
    return 0;
  }
  io.out(`Tokens used since ${(usage.since ?? "").slice(0, 16).replace("T", " ")} (from .harness/log.jsonl):`);
  for (const role of usage.byRole) io.out(`  ${role.role.padEnd(11)} ${describeTotals(role)}`);
  io.out(`  ${"total".padEnd(11)} ${describeTotals(usage.total)}`);
  return 0;
}

/** One line of the table: calls, input (with the share the prompt cache served) and output. */
export function describeTotals(totals: UsageTotals): string {
  const cached =
    totals.cacheReadTokens === 0 ? "" : ` (${Math.round((totals.cacheReadTokens / totals.inputTokens) * 100)}% cached)`;
  return (
    `${totals.calls} call${totals.calls === 1 ? "" : "s"}, ${formatTokens(totals.inputTokens)} in${cached}, ` +
    `${formatTokens(totals.outputTokens)} out`
  );
}
