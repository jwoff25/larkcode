import { estimateTokens } from "@larkcode/providers";
import type { ChatToolResult } from "./chat-tools.js";
import { clipToTokens } from "./context-window.js";

/** The least of each result the model is still shown, however little room there is. */
const MIN_RESULT_TOKENS = 60;

/**
 * The chat tools' results in at most about `maxTokens` tokens: the newest are kept whole and the older ones cut, since
 * the model has already read those once.
 */
export function fitToolResults(results: readonly ChatToolResult[], maxTokens: number): ChatToolResult[] {
  let room = maxTokens;
  return results
    .toReversed()
    .map((result) => {
      const output = clipToTokens(result.output, Math.max(MIN_RESULT_TOKENS, room));
      room -= estimateTokens(output);
      return output === result.output ? result : { ...result, output };
    })
    .toReversed();
}
