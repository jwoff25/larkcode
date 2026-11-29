import { defaultConfig } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import {
  budgetIssues,
  chunkContents,
  chunkIdAt,
  chunkPlanOutputSchema,
  type PlannedChunk,
  planStructureIssues,
} from "./chunk-plan.js";

const chunk = (id: string, files: string[], extra: Partial<PlannedChunk> = {}): PlannedChunk => ({
  id,
  title: `Chunk ${id}`,
  intent: "Adds something.",
  files,
  dependsOn: [],
  verify: "npm test",
  boilerplate: false,
  intermediate: [],
  ...extra,
});

const messages = (chunks: PlannedChunk[], answerKey: string[]) =>
  planStructureIssues(chunks, answerKey).map((issue) => issue.message);

describe("planStructureIssues", () => {
  it("accepts a plan that delivers every answer-key file, building a shared file up in steps", () => {
    const chunks = [
      chunk("001", ["src/a.ts"], { intermediate: [{ path: "src/a.ts", content: "part" }] }),
      chunk("002", ["src/b.ts"], { dependsOn: ["001"] }),
      chunk("003", ["src/a.ts"], { dependsOn: ["001", "002"] }),
    ];
    expect(planStructureIssues(chunks, ["src/a.ts", "src/b.ts"])).toEqual([]);
  });

  it("requires ids in sequence and dependencies on earlier chunks only", () => {
    const chunks = [chunk("001", ["a"], { dependsOn: ["001"] }), chunk("005", ["b"], { dependsOn: ["002"] })];
    expect(messages(chunks, ["a", "b"])).toEqual([
      "chunk 001 can only depend on earlier chunks, not 001",
      "chunk 2 must have id 002; number chunks 001, 002, ...",
      "chunk 002 can only depend on earlier chunks, not 002",
    ]);
  });

  it("rejects files outside the answer key and answer-key files no chunk delivers", () => {
    expect(messages([chunk("001", ["a", "extra"])], ["a", "b"])).toEqual([
      "chunk 001 lists extra, which the answer key doesn't change",
      "no chunk delivers b from the answer key",
    ]);
  });

  it("requires intermediate contents when a later chunk changes the file again, and forbids them otherwise", () => {
    const chunks = [
      chunk("001", ["a"]),
      chunk("002", ["a"], {
        intermediate: [
          { path: "a", content: "x" },
          { path: "other", content: "y" },
        ],
      }),
    ];
    expect(messages(chunks, ["a"])).toEqual([
      "a later chunk changes a again, so chunk 001 must give its full contents after this chunk in intermediate",
      "chunk 002 gives contents for other, which isn't in its files",
      "chunk 002 is the last to change a, so its contents are the answer key's; remove it from intermediate",
    ]);
  });
});

describe("chunkPlanOutputSchema", () => {
  it("reports structural issues as validation errors at the right path", () => {
    const result = chunkPlanOutputSchema(["a"]).safeParse({ chunks: [chunk("002", ["a"])] });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["chunks", 0, "id"],
        message: "chunk 1 must have id 001; number chunks 001, 002, ...",
      }),
    ]);
  });

  it("rejects paths a model may not write, duplicate files and an empty plan", () => {
    const schema = chunkPlanOutputSchema([".harness/plan.json"]);
    expect(schema.safeParse({ chunks: [chunk("001", [".harness/plan.json"])] }).success).toBe(false);
    expect(chunkPlanOutputSchema(["a"]).safeParse({ chunks: [chunk("001", ["a", "a"])] }).success).toBe(false);
    expect(chunkPlanOutputSchema([]).safeParse({ chunks: [] }).success).toBe(false);
  });
});

describe("chunkContents", () => {
  it("uses intermediate contents until the last chunk to touch a file, which gets the answer key's", () => {
    const chunks = [chunk("001", ["a"], { intermediate: [{ path: "a", content: "a v1" }] }), chunk("002", ["a", "b"])];
    expect(
      chunkContents(
        chunks,
        new Map([
          ["a", "a final"],
          ["b", "b final"],
        ]),
      ),
    ).toEqual([
      [{ path: "a", content: "a v1" }],
      [
        { path: "a", content: "a final" },
        { path: "b", content: "b final" },
      ],
    ]);
  });
});

describe("budgetIssues", () => {
  const budget = defaultConfig("custom").budget; // 30 / 70 / 150

  it("flags chunks over budget, with a higher limit for boilerplate, and chunks that change nothing", () => {
    const chunks = [
      chunk("001", ["a"]),
      chunk("002", ["b"], { boilerplate: true }),
      chunk("003", ["c"]),
      chunk("004", ["d"]),
    ];
    expect(budgetIssues(chunks, [70, 150, 71, 0], budget)).toEqual([
      "Chunk 003 changes 71 lines, over its budget of 70. Split it into smaller chunks, or mark it boilerplate if it is only scaffolding, config or data (limit 150).",
      "Chunk 004 changes nothing; drop it or merge it into a neighbour.",
    ]);
    expect(budgetIssues([chunk("001", ["a"], { boilerplate: true })], [151], budget)).toEqual([
      "Chunk 001 changes 151 lines, over its budget of 150. Split it into smaller chunks.",
    ]);
  });

  it("allows small chunks under the target minimum", () => {
    expect(budgetIssues([chunk("001", ["a"])], [3], budget)).toEqual([]);
  });
});

describe("chunkIdAt", () => {
  it("zero-pads chunk numbers", () => {
    expect([0, 9, 99].map(chunkIdAt)).toEqual(["001", "010", "100"]);
  });
});
