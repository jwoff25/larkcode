import type { ModelProvider, TextRequest, TextResponse, TokenUsage } from "@larkcode/providers";
import { estimateRequestTokens } from "@larkcode/providers";
import { MAX_RETRY_REASON, type Role } from "@larkcode/schema";
import type { CheckRun } from "./checks.js";
import type { HarnessStore } from "./store.js";

/** Where call records go: the session's store. */
type LogSink = Pick<HarnessStore, "appendLog">;

/**
 * `provider`, with every request it makes recorded in `log.jsonl` as a `model-call` event: what it was asked for, how
 * long it took (thinking included), its token counts and LarkCode's own estimate of the prompt's size. A failed request is recorded too, then rethrown.
 */
export function loggingCalls(provider: ModelProvider, role: Role, log: LogSink): ModelProvider {
  return {
    id: provider.id,
    capabilities: provider.capabilities,
    async generateText(request: TextRequest): Promise<TextResponse> {
      const startedAt = Date.now();
      const record = (outcome: "ok" | "failed", response?: TextResponse) =>
        log.appendLog({
          ts: new Date().toISOString(),
          type: "model-call",
          role,
          name: request.json?.name ?? (request.tools ? "tools" : "text"),
          ms: Date.now() - startedAt,
          outcome,
          model: provider.id,
          promptTokens: estimateRequestTokens(request),
          ...definedCounts(response?.usage ?? {}),
          ...(response?.stopped ? { stoppedInputTokens: response.stopped.inputTokens } : {}),
          ...(response?.toolCalls ? { tools: response.toolCalls.map(({ name }) => name) } : {}),
          ...(request.retryReason === undefined ? {} : { retryReason: request.retryReason.slice(0, MAX_RETRY_REASON) }),
        });
      let response: TextResponse;
      try {
        response = await provider.generateText(request);
      } catch (err) {
        await record("failed");
        throw err;
      }
      await record("ok", response);
      return response;
    },
  };
}

/** The token counts a provider reported, leaving out the ones it didn't. */
function definedCounts(usage: TokenUsage): TokenUsage {
  return Object.fromEntries(Object.entries(usage).filter(([, count]) => count !== undefined));
}

/** A `CheckWorktree` `onRun` that records each check command in `log.jsonl` as a `check` event. */
export function logCheckRun(log: LogSink): (run: CheckRun) => Promise<void> {
  return ({ step, ms, result }) =>
    log.appendLog({ ts: new Date().toISOString(), type: "check", step, ms, exitCode: result.exitCode });
}
