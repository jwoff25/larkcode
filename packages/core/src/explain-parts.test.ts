import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import type { ExplainPromptInput } from "./explain.js";
import { explainWithParts, MIN_LINES_FOR_PARTS } from "./explain-parts.js";

const inputOf = (lines: number): ExplainPromptInput => {
  const content = Array.from({ length: lines }, (_, i) => `call(${i});\n`).join("");
  const patch = `--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1,${lines} @@\n${content.replace(/^(?=.)/gm, "+")}`;
  return {
    ...{ spec: "A spec.", depth: "brief", position: { index: 1, total: 2 } },
    chunk: {
      ...{ id: "001", title: "Calls", intent: "Call them all.", files: ["a.ts"], estLines: lines, dependsOn: [] },
      ...{ attempts: [], verify: "", status: "presented", boilerplate: false },
    },
    files: [{ path: "a.ts", content, patch }],
    nextChunk: undefined,
  };
};

const NOTE = { file: "a.ts", range: { startLine: 1, endLine: 2 }, kind: "block", text: "Calls two." };
const NOTES = { annotations: [NOTE], whyNotes: [] };
const OVERVIEW = {
  ...{ summary: "Calls them.", unitTests: [], filePurposes: [{ file: "a.ts", purpose: "Calls." }], next: null },
  ...{ folderPurposes: [], fileSummaries: [] },
};

/** An explainer that answers each half by what it is asked, and counts the requests open at once. */
function explainer(answers: { notes: unknown; overview: unknown }) {
  const scripted = scriptedProvider([]);
  let open = 0;
  const seen = { calls: 0, mostOpen: 0 };
  scripted.provider.generateText = async (request) => {
    seen.calls += 1;
    open += 1;
    seen.mostOpen = Math.max(seen.mostOpen, open);
    await new Promise((resolve) => setTimeout(resolve, 5));
    open -= 1;
    const text = request.messages[0]?.content ?? "";
    const answer = text.includes("annotations and whyNotes only")
      ? answers.notes
      : text.includes("everything but annotations")
        ? answers.overview
        : { ...NOTES, ...OVERVIEW };
    if (answer instanceof Error) throw answer;
    return { text: JSON.stringify(answer), usage: {}, finishReason: "stop", warnings: [] };
  };
  return { provider: scripted.provider, seen };
}

describe("explainWithParts", () => {
  it("asks for the two halves of a large chunk's explanation at once, and puts them together", async () => {
    const { provider, seen } = explainer({ notes: NOTES, overview: OVERVIEW });
    const explanation = await explainWithParts(provider, inputOf(MIN_LINES_FOR_PARTS), undefined);
    expect(explanation).toEqual({ ...NOTES, ...OVERVIEW });
    expect(seen).toEqual({ calls: 2, mostOpen: 2 });
  });

  it("asks once for a small chunk, and on a model that answers one request after the other", async () => {
    const small = explainer({ notes: NOTES, overview: OVERVIEW });
    await explainWithParts(small.provider, inputOf(MIN_LINES_FOR_PARTS - 1), undefined);
    expect(small.seen.calls).toBe(1);
    const local = explainer({ notes: NOTES, overview: OVERVIEW });
    await explainWithParts({ ...local.provider, id: "ollama:qwen" }, inputOf(MIN_LINES_FOR_PARTS), undefined);
    expect(local.seen.calls).toBe(1);
  });

  it("keeps one half when the other never comes out right", async () => {
    const { provider } = explainer({
      notes: { annotations: [NOTE, { file: 3 }], whyNotes: "none" },
      overview: OVERVIEW,
    });
    const explanation = await explainWithParts(provider, inputOf(MIN_LINES_FOR_PARTS), undefined);
    expect(explanation).toEqual({ ...NOTES, ...OVERVIEW });
  });

  it("fails when the explainer can't be reached", async () => {
    const { provider } = explainer({
      notes: new ProviderRequestError("scripted:test", "no answer"),
      overview: OVERVIEW,
    });
    await expect(explainWithParts(provider, inputOf(MIN_LINES_FOR_PARTS), undefined)).rejects.toThrow("no answer");
  });
});
