import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { isFixing } from "./chunk-fix.js";
import { rejectedChunkRef } from "./chunk-state.js";
import type { DeliveryEvent } from "./chunk-writer.js";
import { LarkCodeError } from "./errors.js";
import { fixChunk, reject } from "./reject.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import {
  alternativeReply,
  deliveringProject,
  deliveryModels,
  EXPLANATIONS,
  explanationReply,
  MAIN,
  presentChunk,
  SUM_FUNCTION,
  SUM_V1,
} from "./test-fixtures.js";
import { git, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-secret" };
const readProjectFile = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");
const exists = (root: string, path: string) =>
  access(join(root, ...path.split("/"))).then(
    () => true,
    () => false,
  );

describe("reject: rejecting a chunk", () => {
  it("takes the chunk out of the files, records the rejected approach with its reason, and moves to ALTERNATIVE", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    const presented = await presentChunk(root, { providerFor, env });

    const result = await reject(root, { reason: "  too clever  " });

    expect(result).toEqual({
      rejected: "chunk",
      chunkId: "001",
      attempt: { summary: "Adds code to src/sum.mjs.", reason: "too clever", sha: presented.chunk.appliedSha },
      files: ["src/sum.mjs"],
    });
    expect(await exists(root, "src/sum.mjs")).toBe(false);
    expect(await store.readCursor()).toMatchObject({ phase: "ALTERNATIVE", chunkId: "001" });
    const plan = await store.readPlan();
    expect(plan.chunks[0]).toMatchObject({
      status: "pending",
      attempts: [result.rejected === "chunk" && result.attempt],
    });
    // The rejected code is kept by a ref, so git never prunes it.
    expect(git(root, "rev-parse", rejectedChunkRef("001", 1))).toBe(presented.chunk.appliedSha);
  });

  it("leaves out the reason when none is given", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    const result = await reject(root, { reason: "   " });
    expect(result.rejected === "chunk" && result.attempt).not.toHaveProperty("reason");
  });

  it("refuses when the user has changed the chunk's files, unless told to discard the changes", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");

    await expect(reject(root)).rejects.toThrow(
      /You.ve changed src\/sum\.mjs.*rejecting it would undo.*"larkcode reject --discard-edits"/s,
    );
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION" });

    await reject(root, { discardEdits: true });
    expect(await exists(root, "src/sum.mjs")).toBe(false);
  });

  it("refuses at a phase with nothing to reject", async () => {
    const { root } = await deliveringProject(await tempDir());
    await expect(reject(root)).rejects.toThrow(LarkCodeError);
    await expect(reject(root)).rejects.toThrow(/Can't reject anything now: the session is at GENERATE_CHUNK/);
  });
});

describe("nextChunk after a rejection: the alternative", () => {
  it("writes a different approach, shows the chunker the rejected one and why, and rewrites the plan entry", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    await presentChunk(root, { providerFor, env });
    await reject(root, { reason: "I prefer function declarations" });
    const models = deliveryModels([explanationReply("src/sum.mjs", 3, true)], [alternativeReply()]);

    const presented = await presentChunk(root, { providerFor: models.providerFor, env });

    expect(presented.chunk).toMatchObject({ id: "001", source: "alternative" });
    expect(presented.planChunk).toMatchObject({
      title: "Add sum as a function",
      intent: "Declares sum with the function keyword.",
      files: ["src/sum.mjs"],
      estLines: 3,
      status: "presented",
    });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_FUNCTION);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    const prompt = models.chunker.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("Rejected approach 1: Adds code to src/sum.mjs.");
    expect(prompt).toContain("The user's reason: I prefer function declarations");
    expect(prompt).toContain("+export const sum = (a, b) => a + b;");
    expect(prompt).toContain("Chunks still to come:\n- 002 Chunk 002");
  });

  it("sends back an alternative that repeats the rejected code", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await reject(root);
    const models = deliveryModels(
      [explanationReply("src/sum.mjs", 3, true)],
      [alternativeReply(SUM_V1), alternativeReply()],
    );

    const presented = await presentChunk(root, { providerFor: models.providerFor, env });

    expect(presented.chunk.source).toBe("alternative");
    expect(models.chunker.requests.at(-1)?.messages.at(-1)?.content).toContain(
      "That is the approach the user rejected. Write a different one.",
    );
  });

  it("keeps an alternative over the line budget, marking the plan entry, without asking again", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await reject(root);
    const padded = (n: number) => alternativeReply(`${SUM_FUNCTION}${"// note\n".repeat(n)}`);
    const models = deliveryModels([explanationReply("src/sum.mjs", 3, true)], [padded(80)]);
    const budget = { targetMin: 30, targetMax: 50, boilerplateMax: 150 };
    await store.writeConfig({ ...(await store.readConfig()), budget });

    const presented = await presentChunk(root, { providerFor: models.providerFor, env });

    expect(presented.chunk.source).toBe("alternative");
    expect(presented.planChunk).toMatchObject({ estLines: 83, overBudget: budget.targetMax });
    expect((await store.readPlan()).chunks[0]).toMatchObject({ estLines: 83, overBudget: budget.targetMax });
    expect(models.chunker.requests).toHaveLength(1);
  });

  it("brings back the alternative the user saw, rather than the planned code, when they step back over a rejected chunk", async () => {
    const { root } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    await presentChunk(root, { providerFor, env });
    await approve(root);
    await presentChunk(root, { providerFor, env });
    await reject(root, { reason: "no reduce" });
    const loop =
      'import { sum } from "./sum.mjs";\nexport const total = (xs) => {\n  let t = 0;\n  for (const x of xs) t = sum(t, x);\n  return t;\n};\n';
    const alternative = {
      approach: "A loop.",
      title: "Total with a loop",
      intent: "Sums with for...of.",
      files: [{ path: "src/main.mjs", content: loop }],
    };
    const first = deliveryModels([explanationReply("src/main.mjs", 6, true)], [alternative]);
    await presentChunk(root, { providerFor: first.providerFor, env });

    // back undoes the alternative, keeps it and reopens chunk 001; moving on from 001 brings the alternative back
    // as it was, not the plan's code, which is the rejected approach.
    await back(root);
    await approve(root);
    const second = deliveryModels([], []);
    const again = await presentChunk(root, { providerFor: second.providerFor, env });

    expect(again.chunk.source).toBe("alternative");
    expect(second.chunker.requests).toHaveLength(0);
    expect(await readProjectFile(root, "src/main.mjs")).toBe(loop);
  });
  it("still recognises the planned code as rejected after stepping back over an alternative that moved to another file", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    await presentChunk(root, { providerFor, env });
    await approve(root);
    await presentChunk(root, { providerFor, env });
    await reject(root, { reason: "own module" });
    const ownModule = {
      approach: "A module of its own.",
      title: "Total in its own module",
      intent: "Adds total.mjs.",
      files: [{ path: "src/total.mjs", content: MAIN }],
    };
    const first = deliveryModels([explanationReply("src/total.mjs", 2, true)], [ownModule]);
    await presentChunk(root, { providerFor: first.providerFor, env });

    // The plan entry now names src/total.mjs, which the answer key's stage doesn't have. Without the alternative kept
    // by back (as when it no longer fits), the plan's code is written and recognised as the rejected approach.
    await back(root);
    await store.removePrefetch("002");
    await approve(root);
    const second = deliveryModels([explanationReply("src/total.mjs", 2, true)], [ownModule]);
    const again = await presentChunk(root, { providerFor: second.providerFor, env });

    expect(again.chunk.source).toBe("alternative");
    expect(second.chunker.requests).toHaveLength(1);
    expect(await readProjectFile(root, "src/total.mjs")).toBe(MAIN);
    expect(await exists(root, "src/main.mjs")).toBe(false);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "002" });
  });
});

describe("back at ALTERNATIVE", () => {
  it("reopens the previous chunk without touching files", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    await presentChunk(root, { providerFor, env });
    await approve(root);
    await presentChunk(root, { providerFor, env });
    await reject(root);

    const result = await back(root);

    expect(result).toMatchObject({ undone: undefined, reopened: { id: "001" } });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await exists(root, "src/main.mjs")).toBe(false);
  });
});

describe("fixChunk: sending the chunk on show back to be fixed", () => {
  it("keeps the chunk in the files, records the problem as a fix, and the chunker keeps the approach and fixes it", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    const presented = await presentChunk(root, { providerFor, env });

    const result = await fixChunk(root, { problem: "  sum(1, 2) gives 12 in the app  " });

    expect(result).toEqual({
      chunkId: "001",
      attempt: {
        summary: "Adds code to src/sum.mjs.",
        reason: "sum(1, 2) gives 12 in the app",
        kind: "fix",
        sha: presented.chunk.appliedSha,
      },
      files: ["src/sum.mjs"],
    });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await store.readCursor()).toMatchObject({ phase: "ALTERNATIVE", chunkId: "001" });
    expect(isFixing((await store.readPlan()).chunks[0] ?? expect.fail("no chunk"))).toBe(true);

    const fixed = alternativeReply("export const sum = (a, b) => Number(a) + Number(b);\n");
    const models = deliveryModels([explanationReply("src/sum.mjs", 1, true)], [fixed]);
    const again = await presentChunk(root, { providerFor: models.providerFor, env });

    expect(again.chunk.source).toBe("alternative");
    expect(await readProjectFile(root, "src/sum.mjs")).toBe("export const sum = (a, b) => Number(a) + Number(b);\n");
    // Still the whole chunk, not only what the fix changed in it.
    expect(again.chunk.changes[0]?.patch).toContain("new file mode");
    const prompt = models.chunker.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain(`<file path="src/sum.mjs">\n${SUM_V1}`);
    expect(prompt).toContain("What the user wants fixed:\nsum(1, 2) gives 12 in the app");
    expect(prompt).not.toContain("Line budget");
  });

  it("leaves the chunk in the files while the fix is written, and when writing it fails", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await fixChunk(root, { problem: "it crashes" });
    const { providerFor } = deliveryModels([], []);
    const seen: string[] = [];
    const failing = (role: Parameters<typeof providerFor>[0]): ModelProvider => ({
      ...providerFor(role),
      generateText: async () => {
        seen.push(await readProjectFile(root, "src/sum.mjs"));
        throw new LarkCodeError("The model is down.");
      },
    });

    await expect(presentChunk(root, { providerFor: failing, env })).rejects.toThrow("The model is down.");

    expect(new Set(seen)).toEqual(new Set([SUM_V1]));
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await store.readCursor()).toMatchObject({ phase: "ALTERNATIVE", chunkId: "001" });
  });

  it("keeps an edit made to the chunk while it was being fixed, and the chunk with it", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await fixChunk(root, { problem: "it crashes" });
    const edited = `// Mine.\n${SUM_V1}`;
    const { providerFor } = deliveryModels([explanationReply("src/sum.mjs", 3, true)], [alternativeReply()]);
    const editingMeanwhile = (role: Parameters<typeof providerFor>[0]): ModelProvider => {
      const provider = providerFor(role);
      return {
        ...provider,
        generateText: async (request) => {
          await writeFile(join(root, "src", "sum.mjs"), edited);
          return provider.generateText(request);
        },
      };
    };

    await expect(presentChunk(root, { providerFor: editingMeanwhile, env })).rejects.toThrow(
      /src\/sum\.mjs changed while .* was being fixed/,
    );

    expect(await readProjectFile(root, "src/sum.mjs")).toBe(edited);
    expect(await store.readCursor()).toMatchObject({ phase: "ALTERNATIVE", chunkId: "001" });
    await expect(presentChunk(root, { providerFor, env })).rejects.toThrow(/You.ve changed src\/sum\.mjs/);
  });

  it("puts the chunk's files back as shown with discardEdits", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await writeFile(join(root, "src", "sum.mjs"), "broken");

    await fixChunk(root, { problem: "it crashes", discardEdits: true });

    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
  });

  it("finishes writing a fix, or takes the chunk out, after an interrupted run", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await fixChunk(root, { problem: "it crashes" });
    const models = deliveryModels([explanationReply("src/sum.mjs", 3, true)], [alternativeReply()]);
    await presentChunk(root, { providerFor: models.providerFor, env });
    const fixed = await readProjectFile(root, "src/sum.mjs");
    // As if LarkCode had stopped after saving the fix and before writing its files.
    const interrupt = async () => {
      await writeFile(join(root, "src", "sum.mjs"), SUM_V1);
      await store.writeCursor({ ...(await store.readCursor()), phase: "PRESENT", chunkId: "001" });
    };

    await interrupt();
    await presentChunk(root, { providerFor: deliveryModels([], []).providerFor, env });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(fixed);

    await interrupt();
    expect(await back(root)).toMatchObject({ undone: { chunkId: "001" } });
    expect(await exists(root, "src/sum.mjs")).toBe(false);
  });

  it("is taken out of the files by going back while it waits to be fixed", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await fixChunk(root, { problem: "it crashes" });

    expect(await back(root)).toMatchObject({ undone: { chunkId: "001", files: ["src/sum.mjs"] } });

    expect(await exists(root, "src/sum.mjs")).toBe(false);
    expect(await store.readCursor()).toMatchObject({ phase: "PLAN_REVIEW" });
  });

  it("shows the chunk again as it was when its code turns out not to be at fault", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    const [cursor, plan] = await Promise.all([store.readCursor(), store.readPlan()]);
    await fixChunk(root, { problem: "sum is still wrong in the app" });
    const message = "The sum is right. Start your app again.";
    const claim = (id: string) => ({
      toolCalls: [{ id, name: "finish", input: { notTheCode: message } }],
      finishReason: "tool-calls" as const,
    });
    const chunker = scriptedProvider([claim("1"), claim("2")], { toolCalls: true, maxContext: 200_000 });
    const events: DeliveryEvent[] = [];

    const again = await presentChunk(root, {
      providerFor: () => chunker.provider,
      env,
      onProgress: (event) => events.push(event),
    });

    expect(again).toMatchObject({ isNew: false, phase: cursor.phase, chunk: { id: "001" } });
    expect(events.at(-1)).toEqual({ type: "fix-not-the-code", message });
    expect(await store.readCursor()).toEqual(cursor);
    expect(await store.readPlan()).toEqual(plan);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    // Nothing is left half done: the user can go on from here.
    expect(await approve(root)).toMatchObject({ approved: "chunk", chunkId: "001" });
  });

  it("sends back a fix that returns the chunk unchanged", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await fixChunk(root, { problem: "it crashes" });
    const models = deliveryModels(
      [explanationReply("src/sum.mjs", 3, true)],
      [alternativeReply(SUM_V1), alternativeReply()],
    );

    await presentChunk(root, { providerFor: models.providerFor, env });

    expect(models.chunker.requests.at(-1)?.messages.at(-1)?.content).toContain(
      "That is the code the user asked you to fix, unchanged. Fix the problem they found.",
    );
  });

  it("refuses with no problem, at a phase with no chunk on show, and where the user changed the chunk's files", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await expect(fixChunk(root, { problem: "broken" })).rejects.toThrow(/Can't fix the chunk now/);
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env });
    await expect(fixChunk(root, { problem: "   " })).rejects.toThrow(/Say what's wrong/);

    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");
    await expect(fixChunk(root, { problem: "broken" })).rejects.toThrow(
      /You.ve changed src\/sum\.mjs.*Undo your changes to those files first, or approve the chunk/s,
    );
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION" });
  });
});
