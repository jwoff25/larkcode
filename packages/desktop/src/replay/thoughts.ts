import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { ModelProvider } from "@larkcode/providers";

/**
 * `provider`, with what its model thought, said and called in each request added to the end of `file`: for finding out
 * what a slow step was spent on. `label` names the requests, such as the role they are for.
 */
export function savingThoughts(provider: ModelProvider, label: string, file: string): ModelProvider {
  return {
    id: provider.id,
    capabilities: provider.capabilities,
    async generateText(request) {
      const startedAt = Date.now();
      let thoughts = "";
      const response = await provider.generateText({
        ...request,
        onReasoning: (delta) => {
          thoughts += delta;
          request.onReasoning?.(delta);
        },
      });
      const { text, usage, stopped, toolCalls = [] } = response;
      const facts = [
        `${Math.round((Date.now() - startedAt) / 1000)} s`,
        `${usage.outputTokens ?? "?"} output tokens`,
        ...(stopped === undefined ? [] : [`stopped after thinking ${stopped.outputTokens} tokens`]),
        ...(request.thinking === false ? ["asked not to think"] : []),
      ];
      const calls = toolCalls.map(({ name, input }) => `${name} ${JSON.stringify(input)}`);
      await mkdir(dirname(file), { recursive: true });
      await appendFile(
        file,
        `# ${label}: ${facts.join(", ")}\n\n## Thoughts\n\n${thoughts}\n\n## Reply\n\n${[text, ...calls].join("\n\n")}\n\n`,
      );
      return response;
    },
  };
}

/** `provider`, never stopped for writing code in its thoughts: to compare with. */
export function lettingDraft(provider: ModelProvider): ModelProvider {
  return {
    id: provider.id,
    capabilities: provider.capabilities,
    generateText: (request) => provider.generateText({ ...request, maxDraftLines: undefined }),
  };
}
