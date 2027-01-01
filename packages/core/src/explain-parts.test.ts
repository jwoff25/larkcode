import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import type { ExplainedFile, ExplainPromptInput } from "./explain.js";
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

const NO_WAIT = { notesWaitMs: 0 };
const NOTE = { file: "a.ts", range: { startLine: 1, endLine: 2 }, kind: "block", text: "Calls two." };
const NOTES = { annotations: [NOTE] };
const OVERVIEW = {
  ...{ summary: "Calls them.", unitTests: [], filePurposes: [{ file: "a.ts", purpose: "Calls." }], next: null },
  ...{ folderPurposes: [], fileSummaries: [], whyNotes: [] },
};

/** An explainer that answers each part by what it is asked, and counts the requests open at once. */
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
    const answer = text.includes("Answer with annotations only")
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
  it("asks for the notes and the rest of a large chunk's explanation at once, and puts them together", async () => {
    const { provider, seen } = explainer({ notes: NOTES, overview: OVERVIEW });
    const explanation = await explainWithParts(provider, inputOf(MIN_LINES_FOR_PARTS), undefined, NO_WAIT);
    expect(explanation).toEqual({ ...NOTES, ...OVERVIEW });
    expect(seen).toEqual({ calls: 2, mostOpen: 2 });
  });

  it("asks for the notes once the cache can have what they share with the rest, which starts the same", async () => {
    const scripted = scriptedProvider([]);
    const asked: { at: number; text: string; stable: number | undefined }[] = [];
    scripted.provider.generateText = async ({ messages: [first] }) => {
      const text = first?.content ?? "";
      asked.push({ at: Date.now(), text, stable: first?.stablePrefixLength });
      const answer = text.includes("Answer with annotations only") ? NOTES : OVERVIEW;
      return { text: JSON.stringify(answer), usage: {}, finishReason: "stop", warnings: [] };
    };
    await explainWithParts(scripted.provider, inputOf(MIN_LINES_FOR_PARTS), undefined, { notesWaitMs: 60 });
    const [rest, notes] = asked;
    expect(rest?.text).toContain("everything but annotations");
    expect((notes?.at ?? 0) - (rest?.at ?? 0)).toBeGreaterThanOrEqual(50);
    expect(notes?.text.slice(0, notes.stable)).toBe(rest?.text.slice(0, rest.stable));
  });

  it("asks once for a small chunk, and on a model that answers one request after the other", async () => {
    const small = explainer({ notes: NOTES, overview: OVERVIEW });
    await explainWithParts(small.provider, inputOf(MIN_LINES_FOR_PARTS - 1), undefined);
    expect(small.seen.calls).toBe(1);
    const local = explainer({ notes: NOTES, overview: OVERVIEW });
    await explainWithParts({ ...local.provider, id: "ollama:qwen" }, inputOf(MIN_LINES_FOR_PARTS), undefined, NO_WAIT);
    expect(local.seen.calls).toBe(1);
  });

  it("keeps what a part got right when it never comes out right as a whole", async () => {
    const { provider } = explainer({
      notes: { annotations: [NOTE, { file: 3 }] },
      overview: OVERVIEW,
    });
    const explanation = await explainWithParts(provider, inputOf(MIN_LINES_FOR_PARTS), undefined, NO_WAIT);
    expect(explanation).toEqual({ ...NOTES, ...OVERVIEW });
  });

  it("splits the notes by files, about as many lines for each request, and keeps each one's own", async () => {
    const input = inputOf(MIN_LINES_FOR_PARTS);
    const [file] = input.files;
    const paths = ["a.ts", "b.ts", "c.ts", "d.ts"];
    const files = paths.map((path) => ({ ...(file as ExplainedFile), path }));
    const asked: string[] = [];
    const scripted = scriptedProvider([]);
    scripted.provider.generateText = async ({ messages }) => {
      const names = messages[0]?.content.match(/Answer with annotations only, and only for (.*?)\. Someone/)?.[1];
      if (names !== undefined) asked.push(names);
      const all = { annotations: paths.map((path) => ({ ...NOTE, file: path })) };
      const answer = names === undefined ? OVERVIEW : all;
      return { text: JSON.stringify(answer), usage: {}, finishReason: "stop", warnings: [] };
    };
    const explanation = await explainWithParts(scripted.provider, { ...input, files }, undefined, NO_WAIT);
    expect(asked).toEqual(["a.ts, d.ts", "b.ts", "c.ts"]);
    expect(explanation.annotations.map((note) => note.file)).toEqual(paths);
  });

  it("fails when the explainer can't be reached", async () => {
    const { provider } = explainer({
      notes: new ProviderRequestError("scripted:test", "no answer"),
      overview: OVERVIEW,
    });
    await expect(explainWithParts(provider, inputOf(MIN_LINES_FOR_PARTS), undefined, NO_WAIT)).rejects.toThrow(
      "no answer",
    );
  });
});
