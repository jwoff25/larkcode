import type { TokenUsageView } from "@larkcode/rpc";
import { useEffect, useRef, useState } from "react";
import { useSessionContext } from "./session-context.js";

type Totals = TokenUsageView["total"];

/**
 * The tokens this project's model calls have used, read from `.harness/log.jsonl` when the Settings dialog opens: for
 * each role and in all, with the share of input the provider's prompt cache served (it costs a fraction of the rest).
 */
export function TokenUsageSection() {
  const { controls } = useSessionContext();
  const read = useRef(controls.read);
  read.current = controls.read;
  const [usage, setUsage] = useState<TokenUsageView | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    let isCurrent = true;
    read.current("session.tokenUsage", {}).then(
      (read) => {
        if (isCurrent) setUsage(read);
      },
      (err: unknown) => {
        if (isCurrent) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      isCurrent = false;
    };
  }, []);

  return (
    <fieldset>
      <legend>Token use</legend>
      {error ? <p className="error">{error}</p> : null}
      {usage === undefined && !error ? <p className="muted">Reading the log...</p> : null}
      {usage?.total.calls === 0 ? <p className="muted">No model calls yet in this project.</p> : null}
      {usage && usage.total.calls > 0 ? (
        <>
          <p className="muted">
            Every model call since {formatDate(usage.since)}. Cached input is what the provider's prompt cache served,
            which costs a fraction of the rest.
          </p>
          <div className="md-table-wrap">
            <table className="md-table token-usage">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Calls</th>
                  <th>Input</th>
                  <th>Cached</th>
                  <th>Output</th>
                </tr>
              </thead>
              <tbody>
                {usage.byRole.map((row) => (
                  <UsageRow key={row.role} label={row.role} totals={row} />
                ))}
                <UsageRow label="Total" totals={usage.total} />
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </fieldset>
  );
}

function UsageRow({ label, totals }: { label: string; totals: Totals }) {
  return (
    <tr>
      <td>{label}</td>
      <td>{totals.calls}</td>
      <td>{formatTokens(totals.inputTokens)}</td>
      <td>{totals.inputTokens === 0 ? "-" : `${Math.round((totals.cacheReadTokens / totals.inputTokens) * 100)}%`}</td>
      <td>{formatTokens(totals.outputTokens)}</td>
    </tr>
  );
}

/** A token count for people: 950, 12.3k, 1.2M. */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  const [value, unit] = count < 1_000_000 ? [count / 1000, "k"] : [count / 1_000_000, "M"];
  return `${value.toFixed(1).replace(/\.0$/, "")}${unit}`;
}

function formatDate(iso: string | undefined): string {
  return iso === undefined ? "the start" : new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
}
