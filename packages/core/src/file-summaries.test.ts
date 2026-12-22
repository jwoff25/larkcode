import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { readBrowsableFile } from "./code-browser.js";
import { nextChunk } from "./delivery.js";
import type { ExplainedFile } from "./explain.js";
import { describeFiles } from "./file-summaries.js";
import { reexplainChunk } from "./reexplain.js";
import { approve } from "./session.js";
import {
  deliveryModels,
  explanationReply,
  filesReply,
  item,
  justInTimeProject,
  LLD_DESIGN,
  outlined,
  SUM_V1,
} from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";

const added: ExplainedFile = { path: "a.ts", content: "a\n", patch: "--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1 @@\n+a\n" };
const edited: ExplainedFile = { path: "b.ts", content: "b\n", patch: "--- a/b.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-a\n+b\n" };
const noModel = () => scriptedProvider([]).provider;

describe("describeFiles", () => {
  it("compares with the earlier summary, not the model's, and never gives a new file one", async () => {
    const summaries = await describeFiles(noModel(), {
      files: [added, edited],
      before: new Map([["b.ts", "Keeps rooms."]]),
      replies: [
        { file: "a.ts", summary: "Adds `numbers`.\n**Fast**.", before: "Made up." },
        { file: "b.ts", summary: "Keeps rooms and people.", before: "Made up." },
        { file: "elsewhere.ts", summary: "Not in the chunk.", before: null },
      ],
    });
    expect(summaries).toEqual([
      { file: "a.ts", summary: "Adds numbers. Fast.", before: null },
      { file: "b.ts", summary: "Keeps rooms and people.", before: "Keeps rooms." },
    ]);
  });

  it("uses the model's account of an existing file nothing had described", async () => {
    const replies = [{ file: "b.ts", summary: "Keeps rooms and people.", before: "Keeps rooms." }];
    expect(await describeFiles(noModel(), { files: [edited], before: new Map(), replies })).toEqual(replies);
  });

  it("asks once more for only the files the reply left out", async () => {
    const reply = { fileSummaries: [{ file: "b.ts", summary: "Keeps people.", before: null }] };
    const { provider, requests } = scriptedProvider([JSON.stringify(reply)]);
    const summaries = await describeFiles(provider, {
      files: [added, edited],
      before: new Map([["b.ts", "Keeps rooms."]]),
      replies: [{ file: "a.ts", summary: "Adds numbers.", before: null }],
    });
    expect(summaries[1]).toEqual({ file: "b.ts", summary: "Keeps people.", before: "Keeps rooms." });
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0]?.messages)).toContain("- b.ts: Keeps rooms.");
    expect(JSON.stringify(requests[0]?.messages)).not.toContain("a.ts after the chunk");
  });

  it("keeps the earlier summary, or leaves the file out, when the model can't write one", async () => {
    const provider = scriptedProvider(["no", "no", "no", "no", "no"]).provider;
    const before = new Map([["b.ts", "Keeps rooms."]]);
    expect(await describeFiles(provider, { files: [added, edited], before, replies: [] })).toEqual([
      { file: "b.ts", summary: "Keeps rooms.", before: "Keeps rooms." },
    ]);
  });
});

describe("file summaries across chunks", () => {
  const makeDir = useTempDirs();

  it("updates a file's summary from the last approved one and shows it in the code browser", async () => {
    const { root, store } = await justInTimeProject(await makeDir(), {
      design: LLD_DESIGN,
      chunks: [
        outlined("001", ["src/sum.mjs"], [item("sum", "src/sum.mjs")]),
        outlined("002", ["src/sum.mjs"], [item("two", "src/sum.mjs")], { dependsOn: ["001"] }),
        outlined("003", ["src/main.mjs"], [item("total", "src/main.mjs")], { dependsOn: ["002"] }),
      ],
    });
    const { providerFor, explainer } = deliveryModels(
      [
        explanationReply("src/sum.mjs", 1, true),
        explanationReply("src/sum.mjs", 2, true),
        explanationReply("src/sum.mjs", 2, true),
      ],
      [filesReply({ "src/sum.mjs": SUM_V1 }), filesReply({ "src/sum.mjs": `${SUM_V1}export const two = 2;\n` })],
    );
    const first = "This file holds src/sum.mjs. It has 1 lines.";
    const second = "This file holds src/sum.mjs. It has 2 lines.";

    await nextChunk(root, { providerFor, env: process.env });
    expect((await store.readChunk("001")).fileSummaries).toEqual([
      { file: "src/sum.mjs", summary: first, before: null },
    ]);
    expect((await store.readFileSummaries()).files).toEqual([]);
    await approve(root);
    expect((await readBrowsableFile(root, "src/sum.mjs")).summary).toEqual({ text: first, isCurrent: true });

    await nextChunk(root, { providerFor, env: process.env });
    expect(JSON.stringify(explainer.requests[1]?.messages)).toContain(`- src/sum.mjs: ${first}`);
    const updated = [{ file: "src/sum.mjs", summary: second, before: first }];
    expect((await store.readChunk("002")).fileSummaries).toEqual(updated);
    // Explaining the same code again still compares with how it read before the chunk.
    expect((await reexplainChunk(root, { providerFor })).fileSummaries).toEqual(updated);

    await approve(root);
    expect((await store.readFileSummaries()).files.map((s) => s.summary)).toEqual([second]);
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = 0;\n");
    expect((await readBrowsableFile(root, "src/sum.mjs")).summary).toEqual({ text: second, isCurrent: false });
  });
});
