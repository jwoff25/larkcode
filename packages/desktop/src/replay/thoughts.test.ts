import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { lettingDraft, savingThoughts } from "./thoughts.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "larkcode-thoughts-test-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

it("saves what each request was thought, answered and called, in order, and passes the thoughts on", async () => {
  const file = join(dir, "thoughts", "task.md");
  const provider: ModelProvider = {
    id: "test:model",
    capabilities: { maxContext: 100_000 } as ModelProvider["capabilities"],
    generateText: async (request) => {
      request.onReasoning?.("First the ");
      request.onReasoning?.("empty file.");
      return {
        text: "I'll read it.",
        usage: { outputTokens: 40 },
        finishReason: "tool-calls",
        warnings: [],
        stopped: { inputTokens: 10, outputTokens: 30 },
        toolCalls: [{ id: "1", name: "read_file", input: { path: "a.py" } }],
      };
    },
  };
  const heard: string[] = [];
  const saving = savingThoughts(provider, "chunker", file);
  const request = { system: "", messages: [], onReasoning: (delta: string) => heard.push(delta) };
  await saving.generateText(request);
  await saving.generateText({ ...request, thinking: false });

  const [, first, second] = (await readFile(file, "utf8")).split(/^# chunker: /m);
  expect(first).toContain("40 output tokens, stopped after thinking 30 tokens\n");
  expect(first).toContain("First the empty file.");
  expect(first).toContain('I\'ll read it.\n\nread_file {"path":"a.py"}');
  expect(second).toContain("asked not to think");
  expect(heard.join("")).toBe("First the empty file.First the empty file.");
});

it("can let a model draft code in its thoughts", async () => {
  const drafts: unknown[] = [];
  const provider: ModelProvider = {
    id: "test:model",
    capabilities: { maxContext: 100_000 } as ModelProvider["capabilities"],
    generateText: async ({ maxDraftLines }) => {
      drafts.push(maxDraftLines);
      return { text: "", usage: {}, finishReason: "stop", warnings: [] };
    },
  };
  await lettingDraft(provider).generateText({ system: "", messages: [], maxDraftLines: 20 });
  expect(drafts).toEqual([undefined]);
});
