import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Review } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { type Activity, withActivity } from "./activity.js";
import type { DeliveryEvent } from "./chunk-writer.js";
import { nextChunk } from "./delivery.js";
import { LarkCodeError } from "./errors.js";
import { answerReviewItem, decideReviewItem } from "./reconcile.js";
import type { ReconcileEvent } from "./review-items.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import { HARNESS_FILES, type HarnessStore } from "./store.js";
import {
  deliveringProject,
  deliveryModels,
  EXPLANATIONS,
  explanationReply,
  MAIN,
  presentChunk,
  reconcileModels,
  SUM_V1,
  styleReply,
  TEST,
} from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";

// Scripted scenarios, one per kind of edit (PLAN.md section 5). The reconciler is a scripted fake: these cases check
// what LarkCode does with each classification, end to end; how well a real model classifies is for the evals.

const tempDir = useTempDirs();
const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-secret" };
const read = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");

/** A project with chunk 001 (src/sum.mjs) presented and waiting for a decision. */
async function presentedProject(): Promise<{ root: string; store: HarnessStore }> {
  const project = await deliveringProject(await tempDir());
  await presentChunk(project.root, { ...deliveryModels(EXPLANATIONS), env });
  return project;
}

const item = (category: string, fields: Record<string, unknown>, hunks = ["h1"], confidence = 0.95) => ({
  hunks,
  category,
  summary: `A ${category} edit.`,
  confidence,
  ...fields,
});

const BUGGY = "export const sum = (a, b) => a - b;\n";
const STARTED = "export const sum = (a, b) => {\n  // TODO\n};\n";
const COMPLETED = "export const sum = (a, b) => {\n  return a + b;\n};\n";

describe("reconciling the user's edits to a presented chunk", () => {
  it("style: records the convention and approves straight away", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), `// Adds two numbers.\n${SUM_V1}`);
    const { reconciler, reconcile } = reconcileModels([styleReply(["h1"], "Start each module with a comment.")]);
    const events: ReconcileEvent[] = [];

    const result = await approve(root, { reconcile: { ...reconcile, onProgress: (e) => events.push(e) } });

    expect(result).toMatchObject({ approved: "chunk", chunkId: "001", hasEdits: true, nextChunk: { id: "002" } });
    expect(events).toEqual([{ type: "edits-classifying", hunkCount: 1 }]);
    expect(await store.readText(HARNESS_FILES.conventions)).toMatch(/\n- Start each module with a comment\.\n$/);
    expect(await store.readReview("001")).toMatchObject({
      chunkId: "001",
      hunks: [{ id: "h1", file: "src/sum.mjs", patch: expect.stringContaining("+// Adds two numbers.") }],
      items: [{ category: "style", convention: "Start each module with a comment." }],
    });
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
    const prompt = reconciler.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("[h1]\ndiff --git a/src/sum.mjs");
    expect(prompt).toContain("Later chunks not done yet:\n- 002: Chunk 002");
    const transitions = (await store.readLog()).flatMap((e) => (e.type === "transition" ? [`${e.from}>${e.to}`] : []));
    expect(transitions.slice(-2)).toEqual(["AWAIT_DECISION>RECONCILE", "RECONCILE>GENERATE_CHUNK"]);
  });

  it("shows the reviewer generated files by name and size only, and reports each step of the approval", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), `// Adds two numbers.\n${SUM_V1}`);
    const lockfile = `{\n${'  "a": 1,\n'.repeat(500)}  "z": 1\n}\n`;
    await writeFile(join(root, "package-lock.json"), lockfile);
    const { reconciler, reconcile } = reconcileModels([styleReply(["h1", "h2"], "Start each module with a comment.")]);
    const activity: Activity[] = [];

    const result = await withActivity(
      (a) => activity.push(a),
      () => approve(root, { reconcile }),
    );

    expect(result).toMatchObject({ approved: "chunk", hasEdits: true });
    const prompt = reconciler.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain(
      "[package-lock.json is generated (a lockfile, minified code or build output): 503 lines added, 0 removed",
    );
    expect(prompt).not.toContain('"a": 1');
    // The review keeps the whole diff: only the prompt leaves it out.
    const review = await store.readReview("001");
    expect(review.hunks.find((h) => h.file === "package-lock.json")?.patch).toContain('+  "a": 1,');
    const finished = activity.filter((a) => a.done).map((a) => a.message.replace(/\d+s$/, "#s"));
    expect(finished).toEqual(
      expect.arrayContaining([
        "Saving a checkpoint of the project: done in #s",
        "Looking for your edits to the chunk: done in #s",
        "You changed 2 files after the chunk was shown, so I'm checking what each edit means for the rest of the plan before moving on.",
        "package-lock.json is generated (a lockfile, minified code or build output), so the reviewer only sees a one-line summary of it.",
        "Reading your edits: done in #s",
        expect.stringMatching(/^Reviewer \(model\) answered in #s$/),
        "Committing the chunk to your branch: done in #s",
      ]),
    );
    expect(activity.filter((a) => a.isNote).map((a) => a.message)).toHaveLength(2);
  });

  it("bug: flags it with a build-checked fix, waits for the user, and applies the fix only when accepted", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), BUGGY);
    const bug = item("bug", { problem: "sum subtracts.", fix: { files: [{ path: "src/sum.mjs", content: SUM_V1 }] } });
    const { reconcile } = reconcileModels([{ items: [bug] }]);

    const result = await approve(root, { reconcile });

    expect(result).toMatchObject({ approved: "review-pending", chunkId: "001" });
    expect(await store.readCursor()).toMatchObject({ phase: "RECONCILE", chunkId: "001" });
    expect(await read(root, "src/sum.mjs")).toBe(BUGGY);
    const review = await store.readReview("001");
    expect(review.items[0]).toMatchObject({
      category: "bug",
      decision: "pending",
      fix: { changes: [{ file: "src/sum.mjs" }] },
    });
    await expect(approve(root)).rejects.toThrow(/still needs you:\n {2}1\. A bug edit\. \(accept or reject\)/);

    await decideReviewItem(root, 1, "accept");
    expect(await read(root, "src/sum.mjs")).toBe(SUM_V1);
    await expect(decideReviewItem(root, 1, "reject")).rejects.toThrow(/already accepted/);

    const approval = await approve(root);
    expect(approval).toMatchObject({ approved: "chunk", chunkId: "001", hasEdits: true });
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
  });

  it("bug: keeps the user's code when they reject the fix", async () => {
    const { root } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), BUGGY);
    const bug = item("bug", { problem: "sum subtracts.", fix: { files: [{ path: "src/sum.mjs", content: SUM_V1 }] } });
    await approve(root, reconcileModels([{ items: [bug] }]));

    await decideReviewItem(root, 1, "reject");
    await approve(root);

    expect(await read(root, "src/sum.mjs")).toBe(BUGGY);
  });

  it("bug: doesn't offer a fix that breaks the build, and lets the user go on by rejecting", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), BUGGY);
    const broken = { files: [{ path: "src/sum.mjs", content: 'import { nope } from "./nope.mjs";\n' }] };
    await approve(root, reconcileModels([{ items: [item("bug", { problem: "sum subtracts.", fix: broken })] }]));

    const review = await store.readReview("001");
    expect(review.items[0]).toMatchObject({ fix: null, fixProblem: expect.stringMatching(/didn't build/) });
    await expect(decideReviewItem(root, 1, "accept")).rejects.toThrow(/no change to offer for item 1/);
    await decideReviewItem(root, 1, "reject");
    expect(await approve(root)).toMatchObject({ approved: "chunk" });
  });

  it("bug: doesn't offer a fix that changes more lines than the chunk budget", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), BUGGY);
    const padding = Array.from({ length: 210 }, (_, i) => `// line ${i}`).join("\n");
    const huge = { files: [{ path: "src/sum.mjs", content: `${padding}\n${SUM_V1}` }] };
    await approve(root, reconcileModels([{ items: [item("bug", { problem: "sum subtracts.", fix: huge })] }]));

    expect((await store.readReview("001")).items[0]).toMatchObject({
      fix: null,
      fixProblem: expect.stringMatching(/changes 212 lines, over the budget of 200/),
    });
  });

  it("partial: offers a completion in the user's style, written by the chunker and build-checked", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), STARTED);
    const partial = item("partial", { missing: "sum doesn't return anything yet." });
    const { chunker, reconcile } = reconcileModels(
      [{ items: [partial] }],
      [{ files: [{ path: "src/sum.mjs", content: COMPLETED }] }],
    );
    const events: ReconcileEvent[] = [];

    await approve(root, { reconcile: { ...reconcile, onProgress: (e) => events.push(e) } });

    expect(events.map((e) => e.type)).toEqual([
      "edits-classifying",
      "completion-writing",
      "chunk-rewriting",
      "chunk-building",
    ]);
    expect(chunker.requests[0]?.messages[0]?.content).toContain("Still missing: sum doesn't return anything yet.");
    expect((await store.readReview("001")).items[0]).toMatchObject({ category: "partial", decision: "pending" });
    await decideReviewItem(root, 1, "accept");
    expect(await read(root, "src/sum.mjs")).toBe(COMPLETED);
    expect(await approve(root)).toMatchObject({ approved: "chunk" });
  });

  it("early work in full: marks that chunk skipped, then skips it on the way to the next one", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "main.mjs"), MAIN);
    const early = item("early-work", { chunkId: "002", completeness: "full" });
    await approve(root, reconcileModels([{ items: [early] }]));

    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "skipped", "pending"]);
    const events: DeliveryEvent[] = [];
    const result = await nextChunk(root, {
      ...deliveryModels(EXPLANATIONS.slice(2)),
      env,
      onProgress: (e) => events.push(e),
    });

    expect(result).toMatchObject({ done: false, planChunk: { id: "003" }, skipped: [{ id: "002" }] });
    expect(events[0]).toMatchObject({ type: "chunk-skipped", chunk: { id: "002" } });
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "skipped", "presented"]);

    // Going back passes over the skipped chunk to the one before it, which stays approved, and its review with it.
    const backResult = await back(root);
    expect(backResult.reopened?.id).toBe("001");
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "skipped", "pending"]);
  });

  it("going back to an approved chunk whose review skipped a later chunk keeps that chunk skipped", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "test.mjs"), TEST);
    const early = item("early-work", { chunkId: "003", completeness: "full" });
    await approve(root, reconcileModels([{ items: [early] }]));
    const rewrite = { files: [{ path: "src/main.mjs", content: MAIN }] };
    await nextChunk(root, { ...deliveryModels([explanationReply("src/main.mjs", 2, false)], [rewrite]), env });
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "presented", "skipped"]);

    const backResult = await back(root);

    expect(backResult.reopened?.id).toBe("001");
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "pending", "skipped"]);
  });

  it("early work in part: marks that chunk partial so it is rewritten to build on the user's code", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "main.mjs"), 'import { sum } from "./sum.mjs";\n');
    await approve(
      root,
      reconcileModels([{ items: [item("early-work", { chunkId: "002", completeness: "partial" })] }]),
    );

    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "partial", "pending"]);
  });

  it("direction change: records the spec change in the decisions log", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (...xs) => xs.reduce((a, b) => a + b, 0);\n");
    const change = item("direction-change", { specChange: "sum takes any number of arguments." });

    await approve(root, reconcileModels([{ items: [change] }]));

    expect(await store.readText(HARNESS_FILES.spec)).toMatch(
      /## Decisions log\n[\s\S]*- \*\*Changed during "Chunk 001"\*\*: sum takes any number of arguments\.\n$/,
    );
  });

  it("low confidence: asks the user, and uses the reconciler's guess without another call when they confirm it", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), `// Adds two numbers.\n${SUM_V1}`);
    const unsure = item("style", { convention: "Comment every module." }, ["h1"], 0.4);
    const { reconciler, reconcile } = reconcileModels([{ items: [unsure] }]);

    expect(await approve(root, { reconcile })).toMatchObject({ approved: "review-pending" });
    const asked = (await store.readReview("001")).items[0];
    expect(asked).toMatchObject({
      category: "ambiguous",
      question: "LarkCode thinks this is a style preference, but isn't sure. What is it?",
      guess: { category: "style", convention: "Comment every module." },
    });

    const answered = await answerReviewItem(root, 1, "style", reconcile);

    expect(answered.items[0]).toMatchObject({ category: "style", convention: "Comment every module." });
    expect(reconciler.requests).toHaveLength(1);
    await approve(root);
    expect(await store.readText(HARNESS_FILES.conventions)).toContain("- Comment every module.");
  });

  it("ambiguous: asks the reconciler again with the user's answer when it differs from any guess", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");
    const question = item("ambiguous", { question: "Did you mean to swap the operands?" });
    const asStyle = item("style", { convention: "Put the second operand first." });
    const { reconciler, reconcile } = reconcileModels([{ items: [question] }, { items: [asStyle] }]);
    await approve(root, { reconcile });
    expect((await store.readReview("001")).items[0]).toMatchObject({ category: "ambiguous", guess: null });

    await answerReviewItem(root, 1, "style", reconcile);

    expect(reconciler.requests[1]?.messages[0]?.content).toContain("The user says these edits are: style.");
    await approve(root);
    expect(await store.readText(HARNESS_FILES.conventions)).toContain("- Put the second operand first.");
  });

  it("ambiguous: redoes the item from the user's own words, even when it had a guess", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");
    const unsure = item("style", { convention: "Put the second operand first." }, ["h1"], 0.4);
    const asChange = item("direction-change", { specChange: "sum adds its operands in reverse order." });
    const { reconciler, reconcile } = reconcileModels([{ items: [unsure] }, { items: [asChange] }]);
    await approve(root, { reconcile });

    const answered = await answerReviewItem(
      root,
      1,
      { text: "  I want it reversed on purpose for the spec.  " },
      reconcile,
    );

    expect(answered.items[0]).toMatchObject({ category: "direction-change" });
    const prompt = reconciler.requests[1]?.messages[0]?.content ?? "";
    expect(prompt).toContain("You asked the user: LarkCode thinks this is a style preference, but isn't sure.");
    expect(prompt).toContain("They answered in their own words:\nI want it reversed on purpose for the spec.\n");
    expect(prompt).not.toContain("The user says these edits are");
    expect(await store.readReview("001")).toMatchObject({ items: [{ category: "direction-change" }] });
  });

  it("ambiguous: keeps the item a question when the user's own words still don't say what it is", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");
    const first = item("ambiguous", { question: "Did you mean to swap the operands?" });
    const again = item("ambiguous", { question: "Should later chunks keep that order too?" });
    const { reconcile } = reconcileModels([{ items: [first] }, { items: [again] }]);
    await approve(root, { reconcile });

    await answerReviewItem(root, 1, { text: "Not sure yet." }, reconcile);

    expect((await store.readReview("001")).items[0]).toMatchObject({
      category: "ambiguous",
      question: "Should later chunks keep that order too?",
    });
  });

  it("refuses a blank answer of the user's own without calling the reconciler", async () => {
    const { root } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");
    const question = item("ambiguous", { question: "Did you mean to swap the operands?" });
    const { reconciler, reconcile } = reconcileModels([{ items: [question] }]);
    await approve(root, { reconcile });

    await expect(answerReviewItem(root, 1, { text: "   " }, reconcile)).rejects.toThrow("the answer is blank");
    expect(reconciler.requests).toHaveLength(1);
  });

  it("asks again when the reconciler leaves a hunk out, and splits several hunks into items", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), `// Adds two numbers.\n${SUM_V1}`);
    await writeFile(join(root, "src", "main.mjs"), MAIN);
    const missingOne = { items: [item("style", { convention: "Comment modules." })] };
    const both = {
      items: [
        item("style", { convention: "Comment modules." }),
        item("early-work", { chunkId: "002", completeness: "full" }, ["h2"]),
      ],
    };
    const { reconciler, reconcile } = reconcileModels([missingOne, both]);

    await approve(root, { reconcile });

    expect(reconciler.requests).toHaveLength(2);
    const review: Review = await store.readReview("001");
    expect(review.hunks.map((h) => [h.id, h.file])).toEqual([
      ["h1", "src/main.mjs"],
      ["h2", "src/sum.mjs"],
    ]);
  });

  it("back at the review returns to the chunk's decision without touching files; approving reviews again", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), BUGGY);
    const bug = item("bug", { problem: "sum subtracts.", fix: null });
    await approve(root, reconcileModels([{ items: [bug] }]));

    const result = await back(root);

    expect(result).toMatchObject({ leftReview: true, undone: undefined, reopened: { id: "001" } });
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect(await read(root, "src/sum.mjs")).toBe(BUGGY);
    await writeFile(join(root, "src", "sum.mjs"), `// Adds two numbers.\n${SUM_V1}`);
    expect(await approve(root, reconcileModels([styleReply()]))).toMatchObject({ approved: "chunk" });
  });

  it("goes back to the chunk's decision when reviewing the edits fails, so approving again starts afresh", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), `// Adds two numbers.\n${SUM_V1}`);

    await expect(approve(root, reconcileModels([]))).rejects.toThrow(/no reply left/);

    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect(await approve(root, reconcileModels([styleReply()]))).toMatchObject({ approved: "chunk", chunkId: "001" });
  });

  it("moves to RECONCILE only once the review is saved, so a review cut short leaves the session at its decision", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "sum.mjs"), `// Adds two numbers.\n${SUM_V1}`);

    await expect(approve(root, reconcileModels([]))).rejects.toThrow(/no reply left/);

    const transitions = (await store.readLog()).flatMap((e) => (e.type === "transition" ? [`${e.from}>${e.to}`] : []));
    expect(transitions).not.toContain("AWAIT_DECISION>RECONCILE");
    expect(await store.tryReadReview("001")).toBeUndefined();
  });

  it("refuses early work as an answer when no later chunk is still to do, without asking the reconciler", async () => {
    const { root, store } = await presentedProject();
    const plan = await store.readPlan();
    await store.writePlan({ chunks: plan.chunks.map((c) => (c.id === "001" ? c : { ...c, status: "skipped" })) });
    await writeFile(join(root, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");
    const { reconciler, reconcile } = reconcileModels([{ items: [item("ambiguous", { question: "Why swap?" })] }]);
    await approve(root, { reconcile });

    await expect(answerReviewItem(root, 1, "early-work", reconcile)).rejects.toThrow(
      /can't be work from a later chunk: no chunk after 001 is still to do/,
    );
    expect(reconciler.requests).toHaveLength(1);
  });

  it("refuses review commands outside a review, and numbers it doesn't have", async () => {
    const { root } = await presentedProject();
    await expect(decideReviewItem(root, 1, "accept")).rejects.toThrow(/session is at AWAIT_DECISION/);

    await writeFile(join(root, "src", "sum.mjs"), BUGGY);
    await approve(root, reconcileModels([{ items: [item("bug", { problem: "sum subtracts.", fix: null })] }]));

    await expect(decideReviewItem(root, 2, "accept")).rejects.toThrow(/numbered 1 to 1/);
    await expect(answerReviewItem(root, 1, "style", reconcileModels([]).reconcile)).rejects.toThrow(LarkCodeError);
  });
});

describe("skipping chunks the user has already written", () => {
  it("skips a chunk whose rewrite would change nothing, and presents the next one", async () => {
    const { root, store } = await presentedProject();
    await approve(root);
    // Between chunks, the user writes chunk 002's code themselves.
    await writeFile(join(root, "src", "main.mjs"), MAIN);
    const { chunker, providerFor } = deliveryModels(EXPLANATIONS.slice(2), [
      { files: [{ path: "src/main.mjs", content: MAIN }] },
    ]);

    const result = await nextChunk(root, { providerFor, env });

    expect(result).toMatchObject({ done: false, planChunk: { id: "003" }, skipped: [{ id: "002" }] });
    expect(chunker.requests).toHaveLength(1);
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "skipped", "presented"]);
  });

  it("reaches DONE when every remaining chunk is already written", async () => {
    const { root, store } = await presentedProject();
    await writeFile(join(root, "src", "main.mjs"), MAIN);
    const early = [
      item("early-work", { chunkId: "002", completeness: "full" }),
      item("early-work", { chunkId: "003", completeness: "full" }, ["h2"]),
    ];
    await writeFile(join(root, "test.mjs"), "// later\n");
    await approve(root, reconcileModels([{ items: early }]));

    const result = await nextChunk(root, { ...deliveryModels([]), env });

    expect(result).toEqual({
      done: true,
      skipped: [expect.objectContaining({ id: "002" }), expect.objectContaining({ id: "003" })],
    });
    expect(await store.readCursor()).toMatchObject({ phase: "DONE", chunkId: null });
    expect((await back(root)).reopened?.id).toBe("001");
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "skipped", "skipped"]);
  });
});
