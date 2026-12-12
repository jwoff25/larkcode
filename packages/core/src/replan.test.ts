import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ANSWER_KEY_REF, ANSWER_KEY_STAGE_REF_PREFIX } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import type { NextChunkOptions } from "./delivery.js";
import { reject } from "./reject.js";
import { replan } from "./replan.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import {
  deliveringProject,
  deliveryModels,
  explanationReply,
  presentChunk,
  R_B,
  R_D,
  R_E,
  R_TEST,
  REPLAN_EXPLANATIONS,
  REPLAN_SETUP,
  reconcileModels,
} from "./test-fixtures.js";
import { git, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-secret" };
const readProjectFile = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");

const C_RENAMED = "export const cee = 3;\n";
const D_RENAMED = 'import { cee } from "./c.mjs";\nexport const d = cee * 2;\n';

const directionChange = {
  items: [
    {
      hunks: ["h1"],
      category: "direction-change",
      summary: "Renames c to cee.",
      confidence: 0.9,
      specChange: "The constant in c.mjs is called cee.",
    },
  ],
};

const replanReply = {
  chunks: [
    {
      kind: "new",
      id: "004",
      replaces: ["004"],
      title: "Double cee",
      intent: "Exports d, twice cee.",
      files: ["src/d.mjs"],
      dependsOn: ["003"],
      verify: "node test.mjs",
      boilerplate: false,
      contents: [{ path: "src/d.mjs", content: D_RENAMED }],
      reason: "Uses the renamed cee.",
    },
    { kind: "keep", id: "005" },
  ],
  removed: [],
};

/**
 * The five-chunk project with chunks 001 and 002 approved and chunk 003 (c.mjs) presented, then edited by the user to
 * rename `c` to `cee`, and approved: the review finds a change of direction, so the session is at REPLAN.
 */
async function changedDirectionInChunk3() {
  const { root, store } = await deliveringProject(await tempDir(), REPLAN_SETUP);
  const delivery = deliveryModels(REPLAN_EXPLANATIONS);
  const options: NextChunkOptions = { providerFor: delivery.providerFor, env };
  for (let i = 0; i < 2; i++) {
    await presentChunk(root, options);
    await approve(root);
  }
  await presentChunk(root, options);
  await writeFile(join(root, "src", "c.mjs"), C_RENAMED);
  const { reconcile } = reconcileModels([directionChange]);
  const approval = await approve(root, { reconcile });
  return { root, store, options, approval };
}

describe("minimal re-plan after a direction change", () => {
  it("moves to REPLAN when the approval changed direction and later chunks remain", async () => {
    const { store, approval } = await changedDirectionInChunk3();

    expect(approval).toMatchObject({ approved: "chunk", chunkId: "003", replanning: true, nextChunk: { id: "004" } });
    expect(await store.readCursor()).toMatchObject({ phase: "REPLAN", chunkId: "003" });
    expect(await store.readReplan()).toMatchObject({
      chunkId: "003",
      triggers: ["direction-change"],
      reasons: ["The constant in c.mjs is called cee."],
      status: "requested",
      proposal: null,
    });
    expect(await store.readText("spec.md")).toContain(
      "- **Changed during chunk 003**: The constant in c.mjs is called cee.",
    );
  });

  it("regenerates only the chunk that depends on the change, then delivers the new plan from the answer key", async () => {
    const { root, store, options } = await changedDirectionInChunk3();
    const answerKeyBefore = await store.readAnswerKey();
    const planBefore = await store.readPlan();
    const chunker = deliveryModels([], [replanReply]);

    const result = await replan(root, { providerFor: chunker.providerFor, env });

    expect(result.outcome).toBe("proposed");
    if (result.outcome !== "proposed") return;
    expect(result.proposal).toMatchObject({
      changedFiles: ["src/c.mjs"],
      affected: ["004"],
      diff: [{ kind: "modified", chunkId: "004", title: "Double cee", reason: "Uses the renamed cee." }],
      drift: { chunksAdded: 0, chunksRemoved: 0, chunksModified: 1 },
    });
    // c.mjs (the user's rename: 1 line out, 1 in) and d.mjs (both lines).
    expect(result.proposal.drift.answerKeyLines).toBe(6);
    expect(result.proposal.chunks.map((c) => c.id)).toEqual(["004", "005"]);
    expect(await store.readCursor()).toMatchObject({ phase: "REPLAN_REVIEW", chunkId: "003" });
    const prompt = chunker.chunker.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("- 004 [AFFECTED] Chunk 004");
    expect(prompt).toContain("- 005 [keep] Chunk 005");
    expect(prompt).toContain("- The constant in c.mjs is called cee.");
    expect(prompt).toContain("+export const cee = 3;");
    // Nothing changes until the user approves the plan diff.
    expect(await store.readPlan()).toEqual(planBefore);

    const approval = await approve(root);

    expect(approval).toMatchObject({ approved: "replan", nextChunk: { id: "004", title: "Double cee" } });
    const plan = await store.readPlan();
    expect(plan.chunks.slice(0, 3)).toEqual(planBefore.chunks.slice(0, 3).map((c, i) => (i === 2 ? { ...c } : c)));
    expect(plan.chunks[3]).toMatchObject({ id: "004", title: "Double cee", status: "pending", estLines: 2 });
    expect(plan.chunks[4]).toEqual(planBefore.chunks[4]);
    const answerKey = await store.readAnswerKey();
    const replanned = await store.readReplan();
    expect(replanned.status).toBe("approved");
    expect(answerKey.stages[2]?.sha).toBe(replanned.baseSha);
    expect(answerKey.stages.slice(0, 2)).toEqual(answerKeyBefore.stages.slice(0, 2));
    expect(answerKey.sha).toBe(answerKey.stages[4]?.sha);
    expect(git(root, "rev-parse", ANSWER_KEY_REF)).toBe(answerKey.sha);
    expect(git(root, "rev-parse", `${ANSWER_KEY_STAGE_REF_PREFIX}004`)).toBe(answerKey.stages[3]?.sha);
    const log = await store.readLog();
    expect(log.filter((e) => e.type === "replan")).toEqual([
      expect.objectContaining({ chunkId: "003", outcome: "approved", drift: result.proposal.drift }),
    ]);

    // The rest comes straight from the new answer key: no rewrite needed, so no more chunker calls.
    const fourth = await presentChunk(root, options);
    expect(fourth.chunk.source).toBe("answer-key");
    expect(await readProjectFile(root, "src/d.mjs")).toBe(D_RENAMED);
    await approve(root);
    const fifth = await presentChunk(root, options);
    expect(fifth.chunk.source).toBe("answer-key");
    await approve(root);
    expect(chunker.chunker.requests).toHaveLength(1);
    expect(await store.readCursor()).toMatchObject({ phase: "DONE" });
    expect(await readProjectFile(root, "src/b.mjs")).toBe(R_B);
    expect(await readProjectFile(root, "src/e.mjs")).toBe(R_E);
    expect(await readProjectFile(root, "test.mjs")).toBe(R_TEST);
  });

  it("revises the proposal from feedback, keeping the affected set", async () => {
    const { root, store } = await changedDirectionInChunk3();
    const withTitle = (title: string) => ({
      ...replanReply,
      chunks: [{ ...replanReply.chunks[0], title }, replanReply.chunks[1]],
    });
    const chunker = deliveryModels([], [withTitle("Double cee"), withTitle("Twice cee")]);
    await replan(root, { providerFor: chunker.providerFor, env });

    await expect(replan(root, { providerFor: chunker.providerFor, env })).rejects.toThrow(/Pass --feedback/);
    const revised = await replan(root, { providerFor: chunker.providerFor, env, feedback: "Call it twice" });

    expect(revised.outcome === "proposed" && revised.proposal.chunks[0]?.title).toBe("Twice cee");
    const prompt = chunker.chunker.requests[1]?.messages[0]?.content ?? "";
    expect(prompt).toContain("Revise it to address this feedback from the user: Call it twice");
    expect(prompt).toContain('"title":"Double cee"');
    expect(await store.readCursor()).toMatchObject({ phase: "REPLAN_REVIEW" });
  });

  it("sends problems back to the chunker, such as dropping an unaffected chunk or breaking the build", async () => {
    const { root } = await changedDirectionInChunk3();
    const dropsKept = { chunks: [replanReply.chunks[0]], removed: [] };
    const breaksBuild = {
      ...replanReply,
      chunks: [{ ...replanReply.chunks[0], contents: [{ path: "src/d.mjs", content: R_D }] }, replanReply.chunks[1]],
    };
    const chunker = deliveryModels([], [dropsKept, breaksBuild, replanReply]);

    const result = await replan(root, { providerFor: chunker.providerFor, env });

    expect(result.outcome).toBe("proposed");
    expect(chunker.chunker.requests).toHaveLength(3);
    expect(chunker.chunker.requests[1]?.messages.at(-1)?.content).toContain("keep every unaffected chunk");
    expect(chunker.chunker.requests[2]?.messages.at(-1)?.content).toContain(
      "After chunk 004 the project doesn't build.",
    );
  });

  it("keeps the re-plan closest to the line budget when the chunker can't split a new chunk, and marks it", async () => {
    const { root, store } = await changedDirectionInChunk3();
    const padded = (n: number) => ({
      ...replanReply,
      chunks: [
        {
          ...replanReply.chunks[0],
          contents: [{ path: "src/d.mjs", content: `${"// note\n".repeat(n)}${D_RENAMED}` }],
        },
        replanReply.chunks[1],
      ],
    });
    const chunker = deliveryModels([], [padded(120), padded(90), padded(150)]);
    const { budget } = await store.readConfig();

    const result = await replan(root, { providerFor: chunker.providerFor, env });

    expect(result.outcome).toBe("proposed");
    if (result.outcome !== "proposed") return;
    expect(chunker.chunker.requests).toHaveLength(3);
    expect(chunker.chunker.requests[1]?.messages.at(-1)?.content).toContain(`over its budget of ${budget.targetMax}`);
    expect(result.proposal.chunks[0]).toMatchObject({ id: "004", estLines: 92, overBudget: budget.targetMax });
    expect(result.proposal.chunks[1]?.overBudget).toBeUndefined();

    await approve(root);
    expect((await store.readPlan()).chunks[3]).toMatchObject({ id: "004", overBudget: budget.targetMax });
  });

  it("keeps the old plan when the user rejects the re-plan; the next chunk is rewritten to fit instead", async () => {
    const { root, store, options } = await changedDirectionInChunk3();
    const planBefore = await store.readPlan();
    const answerKeyBefore = await store.readAnswerKey();
    await replan(root, { providerFor: deliveryModels([], [replanReply]).providerFor, env });

    const result = await reject(root);

    expect(result).toMatchObject({ rejected: "replan", nextChunk: { id: "004" } });
    expect(await store.readPlan()).toEqual(planBefore);
    expect(await store.readAnswerKey()).toEqual(answerKeyBefore);
    expect((await store.readReplan()).status).toBe("declined");
    expect((await store.readLog()).filter((e) => e.type === "replan")).toEqual([
      expect.objectContaining({
        outcome: "declined",
        drift: { chunksAdded: 0, chunksRemoved: 0, chunksModified: 0, answerKeyLines: 0 },
      }),
    ]);
    const rewrite = deliveryModels(
      [explanationReply("src/d.mjs", 2, true)],
      [{ files: [{ path: "src/d.mjs", content: D_RENAMED }] }],
    );
    const next = await presentChunk(root, { ...options, providerFor: rewrite.providerFor });
    expect(next.chunk.source).toBe("regenerated");
  });

  it("goes back to the approved chunk's decision from REPLAN_REVIEW, dropping the re-plan", async () => {
    const { root, store } = await changedDirectionInChunk3();
    await replan(root, { providerFor: deliveryModels([], [replanReply]).providerFor, env });

    const result = await back(root);

    expect(result).toMatchObject({ undone: undefined, reopened: { id: "003" } });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "003" });
    expect((await store.readPlan()).chunks[2]?.status).toBe("presented");
    expect((await store.readReplan()).status).toBe("declined");
    expect(await readProjectFile(root, "src/c.mjs")).toBe(C_RENAMED);
  });
  it("going back from REPLAN reopens chunks the review marked as already written, and re-approving logs the change once", async () => {
    const { root, store } = await deliveringProject(await tempDir(), REPLAN_SETUP);
    const options: NextChunkOptions = { providerFor: deliveryModels(REPLAN_EXPLANATIONS).providerFor, env };
    for (let i = 0; i < 2; i++) {
      await presentChunk(root, options);
      await approve(root);
    }
    await presentChunk(root, options);
    await writeFile(join(root, "src", "c.mjs"), C_RENAMED);
    await writeFile(join(root, "src", "e.mjs"), R_E);
    const review = {
      items: [
        { ...directionChange.items[0], hunks: ["h1"] },
        {
          hunks: ["h2"],
          category: "early-work",
          summary: "Writes e.mjs.",
          confidence: 0.9,
          chunkId: "005",
          completeness: "full",
        },
      ],
    };
    await approve(root, reconcileModels([review]));
    expect((await store.readPlan()).chunks[4]?.status).toBe("skipped");

    await back(root);

    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual([
      "approved",
      "approved",
      "presented",
      "pending",
      "pending",
    ]);
    await approve(root, reconcileModels([review]));
    expect(await store.readCursor()).toMatchObject({ phase: "REPLAN", chunkId: "003" });
    const spec = await readFile(join(root, ".harness", "spec.md"), "utf8");
    expect(spec.split("The constant in c.mjs is called cee.")).toHaveLength(2);
  });
});

describe("re-plan after an approved alternative", () => {
  it("re-stages the plan without a model when no later chunk depends on the change, and moves on", async () => {
    const { root, store } = await deliveringProject(await tempDir(), REPLAN_SETUP);
    const delivery = deliveryModels(REPLAN_EXPLANATIONS);
    const options: NextChunkOptions = { providerFor: delivery.providerFor, env };
    for (let i = 0; i < 3; i++) {
      await presentChunk(root, options);
      await approve(root);
    }
    await presentChunk(root, options);
    await reject(root, { reason: "add, don't multiply" });
    const sum = 'import { c } from "./c.mjs";\nexport const d = c + c;\n';
    const alternative = deliveryModels(
      [explanationReply("src/d.mjs", 2, true)],
      [
        {
          approach: "Addition.",
          title: "Double c by adding",
          intent: "d is c + c.",
          files: [{ path: "src/d.mjs", content: sum }],
        },
      ],
    );
    await presentChunk(root, { ...options, providerFor: alternative.providerFor });

    const approval = await approve(root);
    expect(approval).toMatchObject({ approved: "chunk", chunkId: "004", replanning: true });
    expect(await store.readText("spec.md")).toContain(
      '- **Changed during chunk 004**: Rejected "Adds code to src/d.mjs." (add, don\'t multiply); went with: Double c by adding. d is c + c.',
    );

    const result = await replan(root, {
      providerFor: () => {
        throw new Error("no model should be needed");
      },
      env,
    });

    expect(result).toMatchObject({ outcome: "no-change", nextChunk: { id: "005" } });
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "005" });
    const log = (await store.readLog()).filter((e) => e.type === "replan");
    expect(log).toEqual([
      expect.objectContaining({
        chunkId: "004",
        outcome: "no-change",
        drift: { chunksAdded: 0, chunksRemoved: 0, chunksModified: 0, answerKeyLines: 2 },
      }),
    ]);
    const last = await presentChunk(root, options);
    expect(last.chunk.source).toBe("answer-key");
    expect(await readProjectFile(root, "src/d.mjs")).toBe(sum);
  });

  it("treats a kept chunk that no longer builds as affected, even without a declared dependency", async () => {
    // Chunk 004 imports c from chunk 003's file without listing 003 in dependsOn.
    const setup = {
      ...REPLAN_SETUP,
      plan: {
        chunks: REPLAN_SETUP.plan.chunks.map((c) => (c.id === "004" ? { ...c, dependsOn: [] } : c)),
      },
    };
    const { root, store } = await deliveringProject(await tempDir(), setup);
    const options: NextChunkOptions = { providerFor: deliveryModels(REPLAN_EXPLANATIONS).providerFor, env };
    for (let i = 0; i < 2; i++) {
      await presentChunk(root, options);
      await approve(root);
    }
    await presentChunk(root, options);
    await reject(root, { reason: "call it cee" });
    const alternative = deliveryModels(
      [explanationReply("src/c.mjs", 1, true)],
      [
        {
          approach: "Renamed.",
          title: "Add cee",
          intent: "Exports cee.",
          files: [{ path: "src/c.mjs", content: C_RENAMED }],
        },
      ],
    );
    await presentChunk(root, { ...options, providerFor: alternative.providerFor });
    await approve(root);
    const chunker = deliveryModels(
      [],
      [{ ...replanReply, chunks: [{ ...replanReply.chunks[0], dependsOn: [] }, replanReply.chunks[1]] }],
    );

    const result = await replan(root, { providerFor: chunker.providerFor, env });

    expect(result.outcome === "proposed" && result.proposal.affected).toEqual(["004"]);
    expect(chunker.chunker.requests).toHaveLength(1);
    expect(await store.readCursor()).toMatchObject({ phase: "REPLAN_REVIEW" });
  });
});
