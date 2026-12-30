import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelProvider, TextRequest, TextResponse, TokenUsage } from "@larkcode/providers";
import { estimateRequestTokens } from "@larkcode/providers";
import { MAX_RETRY_REASON, type Role } from "@larkcode/schema";
import type { CheckRun, CommandResult, Trial } from "./checks.js";
import type { HarnessStore } from "./store.js";

/** Where call records go: the session's store. */
type LogSink = Pick<HarnessStore, "appendLog">;

const chunkBeingWritten = new AsyncLocalStorage<string>();

/** Runs `action`, and has every model call made in it logged as made for chunk `chunkId`. */
export function forChunk<T>(chunkId: string, action: () => Promise<T>): Promise<T> {
  return chunkBeingWritten.run(chunkId, action);
}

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
      const chunkId = chunkBeingWritten.getStore();
      const record = (outcome: "ok" | "failed", response?: TextResponse) =>
        log.appendLog({
          ts: new Date().toISOString(),
          type: "model-call",
          role,
          name: request.json?.name ?? (request.tools ? "tools" : "text"),
          ms: Date.now() - startedAt,
          outcome,
          model: provider.id,
          ...(chunkId === undefined ? {} : { chunkId }),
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

/** How much of a throwaway test's code the log keeps. */
const MAX_TRIAL_CHARS = 6_000;

/** Records every throwaway test in `log.jsonl`. */
export function logTrial(log: LogSink): (trial: Trial, result: CommandResult) => Promise<void> {
  return ({ path, content }, { exitCode }) =>
    log.appendLog({
      ts: new Date().toISOString(),
      type: "trial",
      path,
      content: content.slice(0, MAX_TRIAL_CHARS),
      exitCode,
    });
}

/** A `CheckWorktree` `onRun` that records each check command in `log.jsonl` as a `check` event. */
export function logCheckRun(log: LogSink): (run: CheckRun) => Promise<void> {
  return ({ step, ms, result }) =>
    log.appendLog({ ts: new Date().toISOString(), type: "check", step, ms, exitCode: result.exitCode });
}
