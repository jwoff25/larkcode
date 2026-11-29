import type { PlanChunk } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import {
  affectedChunkIds,
  driftOf,
  type NewEntry,
  nextFreeChunkId,
  planDiff,
  type ReplanOutput,
  type ReplanShape,
  replannedChunks,
  replanOutputSchema,
  replanStructureIssues,
} from "./replan-plan.js";

const chunk = (id: string, files: string[], extra: Partial<PlanChunk> = {}): PlanChunk => ({
  id,
  title: `Chunk ${id}`,
  intent: `Adds ${id}.`,
  files,
  estLines: 10,
  dependsOn: [],
  verify: "node test.mjs",
  status: "pending",
  attempts: [],
  boilerplate: false,
  ...extra,
});

const newEntry = (id: string, files: string[], extra: Partial<NewEntry> = {}): NewEntry => ({
  kind: "new",
  id,
  replaces: [id],
  title: `New ${id}`,
  intent: `Redoes ${id}.`,
  files,
  dependsOn: [],
  verify: "node test.mjs",
  boilerplate: false,
  contents: files.map((path) => ({ path, content: `// ${id}\n` })),
  reason: `Fits the change in ${id}.`,
  ...extra,
});

const keep = (id: string) => ({ kind: "keep" as const, id });

// 003 is the trigger. 004 depends on it; 005 shares no file and depends only on 002; 006 depends on 004.
const done = [
  chunk("001", ["src/a.mjs"], { status: "approved" }),
  chunk("002", ["src/b.mjs"], { status: "approved", dependsOn: ["001"] }),
  chunk("003", ["src/c.mjs"], { status: "approved" }),
];
const remaining = [
  chunk("004", ["src/d.mjs"], { dependsOn: ["003"] }),
  chunk("005", ["src/e.mjs"], { dependsOn: ["002"] }),
  chunk("006", ["src/f.mjs"], { dependsOn: ["004"] }),
];
const shape: ReplanShape = { done, remaining, affected: ["004", "006"] };

describe("affectedChunkIds", () => {
  it("marks chunks that depend on the changed chunk, and their dependents, but not the rest", () => {
    expect(affectedChunkIds(remaining, { triggerId: "003", changedFiles: ["src/c.mjs"] })).toEqual(["004", "006"]);
  });

  it("marks chunks that change a file where the project departs from the plan", () => {
    expect(affectedChunkIds(remaining, { triggerId: "003", changedFiles: ["src/e.mjs"] })).toEqual([
      "004",
      "005",
      "006",
    ]);
  });

  it("counts an affected chunk's files as changed for the chunks after it", () => {
    const sharing = [chunk("004", ["src/d.mjs"], { dependsOn: ["003"] }), chunk("005", ["src/d.mjs", "src/e.mjs"])];
    expect(affectedChunkIds(sharing, { triggerId: "003", changedFiles: [] })).toEqual(["004", "005"]);
  });

  it("never marks chunks that are done or skipped, nor follows dependencies through them", () => {
    const mixed = [
      chunk("004", ["src/c.mjs"], { status: "skipped", dependsOn: ["003"] }),
      chunk("005", ["src/e.mjs"], { dependsOn: ["004"] }),
      chunk("006", ["src/c.mjs"], { status: "partial" }),
    ];
    expect(affectedChunkIds(mixed, { triggerId: "003", changedFiles: ["src/c.mjs"] })).toEqual(["006"]);
  });

  it("marks seeds and what depends on them", () => {
    expect(affectedChunkIds(remaining, { triggerId: "001", changedFiles: [], seeds: ["005"] })).toEqual(["005"]);
    expect(affectedChunkIds(remaining, { triggerId: "001", changedFiles: [], seeds: ["004"] })).toEqual(["004", "006"]);
  });

  it("returns nothing when no chunk is touched", () => {
    expect(affectedChunkIds(remaining, { triggerId: "001", changedFiles: ["README.md"] })).toEqual([]);
    expect(affectedChunkIds([], { triggerId: "003", changedFiles: ["src/c.mjs"] })).toEqual([]);
  });
});

describe("replanStructureIssues", () => {
  const valid: ReplanOutput = {
    chunks: [newEntry("004", ["src/d.mjs"], { dependsOn: ["003"] }), keep("005"), newEntry("006", ["src/f.mjs"])],
    removed: [],
  };
  const messages = (output: ReplanOutput) => replanStructureIssues(output, shape).map((i) => i.message);

  it("accepts a re-plan that keeps the unaffected chunks and replaces the affected ones", () => {
    expect(messages(valid)).toEqual([]);
    expect(replanOutputSchema(shape).safeParse(valid).success).toBe(true);
  });

  it("accepts an affected chunk that is removed, merged or split into added chunks", () => {
    expect(
      messages({
        chunks: [newEntry("004", ["src/d.mjs"]), keep("005")],
        removed: [{ id: "006", reason: "Not needed." }],
      }),
    ).toEqual([]);
    expect(
      messages({
        chunks: [newEntry("007", ["src/d.mjs", "src/f.mjs"], { replaces: ["004", "006"] }), keep("005")],
        removed: [],
      }),
    ).toEqual([]);
    expect(
      messages({
        chunks: [
          newEntry("004", ["src/d.mjs"]),
          newEntry("007", ["src/g.mjs"], { replaces: [], dependsOn: ["004"] }),
          keep("005"),
          newEntry("006", ["src/f.mjs"], { dependsOn: ["007"] }),
        ],
        removed: [],
      }),
    ).toEqual([]);
  });

  it("requires every unaffected chunk to be kept, in order", () => {
    expect(messages({ ...valid, chunks: valid.chunks.filter((c) => c.kind !== "keep") })).toEqual([
      'keep every unaffected chunk, in its order, as {"kind":"keep"}: 005; you kept none',
    ]);
  });

  it("requires each affected chunk to be replaced or removed exactly once, and nothing else", () => {
    expect(messages({ chunks: [newEntry("004", ["src/d.mjs"]), keep("005")], removed: [] })).toEqual([
      "affected chunk 006 must be replaced by exactly one new chunk or listed in removed, not 0 times",
    ]);
    expect(messages({ ...valid, removed: [{ id: "006", reason: "Twice." }] })).toEqual([
      "affected chunk 006 must be replaced by exactly one new chunk or listed in removed, not 2 times",
    ]);
    expect(messages({ ...valid, removed: [{ id: "005", reason: "Unaffected." }] })).toContain(
      "005 isn't an affected chunk; only 004, 006 can be replaced or removed",
    );
  });

  it("rejects ids already in use and dependencies on chunks that don't come earlier", () => {
    const reused: ReplanOutput = {
      chunks: [newEntry("002", ["src/d.mjs"], { replaces: ["004"] }), keep("005"), newEntry("006", ["src/f.mjs"])],
      removed: [],
    };
    expect(messages(reused)).toEqual([
      "chunk id 002 is already used; a new chunk takes the id of a chunk it replaces, or a new id from 007 on",
    ]);
    const forward: ReplanOutput = {
      chunks: [newEntry("004", ["src/d.mjs"], { dependsOn: ["006"] }), keep("005"), newEntry("006", ["src/f.mjs"])],
      removed: [],
    };
    expect(messages(forward)).toEqual(["chunk 004 depends on 006, which isn't an earlier chunk in the new plan"]);
  });

  it("requires contents for exactly a new chunk's files", () => {
    const output: ReplanOutput = {
      chunks: [
        newEntry("004", ["src/d.mjs"], { contents: [{ path: "src/x.mjs", content: "" }] }),
        keep("005"),
        newEntry("006", ["src/f.mjs"]),
      ],
      removed: [],
    };
    expect(messages(output)).toEqual([
      "chunk 004 lists src/d.mjs but gives no contents for it",
      "chunk 004 gives contents for src/x.mjs, which isn't in its files",
    ]);
  });

  it("rejects a new chunk that changes a file a later kept chunk rewrites", () => {
    const output: ReplanOutput = {
      chunks: [newEntry("004", ["src/d.mjs", "src/e.mjs"]), keep("005"), newEntry("006", ["src/f.mjs"])],
      removed: [],
    };
    expect(messages(output)).toEqual([
      "chunk 004 changes src/e.mjs, which kept chunk 005 rewrites later; leave src/e.mjs alone",
    ]);
  });
});

describe("nextFreeChunkId", () => {
  it("is one past the highest id in the plan", () => {
    expect(nextFreeChunkId(shape)).toBe("007");
  });
});

describe("planDiff, driftOf and replannedChunks", () => {
  const output: ReplanOutput = {
    chunks: [
      newEntry("004", ["src/d.mjs"]),
      newEntry("007", ["src/g.mjs"], { replaces: [] }),
      keep("005"),
      newEntry("008", ["src/f.mjs"], { replaces: ["006"] }),
    ],
    removed: [],
  };

  it("lists modified, added and removed chunks with their reasons, and leaves kept chunks out", () => {
    expect(planDiff(output, shape, new Set())).toEqual([
      { kind: "modified", chunkId: "004", title: "New 004", reason: "Fits the change in 004." },
      { kind: "added", chunkId: "007", title: "New 007", reason: "Fits the change in 007." },
      { kind: "added", chunkId: "008", title: "New 008", reason: "Fits the change in 008." },
      { kind: "removed", chunkId: "006", title: "Chunk 006", reason: "Replaced by 008: Fits the change in 008." },
    ]);
  });

  it("calls a regenerated chunk that came out the same unchanged, and doesn't count it as drift", () => {
    const diff = planDiff(output, shape, new Set(["004"]));
    expect(diff[0]).toMatchObject({ kind: "unchanged", chunkId: "004" });
    expect(driftOf(diff, 12)).toEqual({ chunksAdded: 2, chunksRemoved: 1, chunksModified: 0, answerKeyLines: 12 });
  });

  it("uses the reason given for a removed chunk", () => {
    const removed: ReplanOutput = {
      chunks: [newEntry("004", ["src/d.mjs"]), keep("005")],
      removed: [{ id: "006", reason: "Gone." }],
    };
    expect(planDiff(removed, shape, new Set()).at(-1)).toEqual({
      kind: "removed",
      chunkId: "006",
      title: "Chunk 006",
      reason: "Gone.",
    });
  });

  it("builds the new chunks: kept ones as they were, new ones pending with their real line counts", () => {
    const withAttempts = [chunk("004", ["src/d.mjs"], { attempts: [{ summary: "Old way" }] }), ...remaining.slice(1)];
    const chunks = replannedChunks(output, withAttempts, [5, 6, 7, 8]);
    expect(chunks.map((c) => [c.id, c.status, c.estLines])).toEqual([
      ["004", "pending", 5],
      ["007", "pending", 6],
      ["005", "pending", 7],
      ["008", "pending", 8],
    ]);
    expect(chunks[0]?.attempts).toEqual([{ summary: "Old way" }]);
    expect(chunks[1]?.attempts).toEqual([]);
    expect(chunks[2]).toEqual({ ...remaining[1], estLines: 7 });
  });
});
