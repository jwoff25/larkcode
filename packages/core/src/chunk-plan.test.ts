import { defaultConfig, type PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { alternativePrompt } from "./alternative.js";
import {
  budgetIssues,
  CHUNK_TITLE_RULE,
  checkBudget,
  chunkContents,
  chunkIdAt,
  chunkPlanOutputSchema,
  chunkPlanPrompt,
  oversizeWarning,
  type PlannedChunk,
  planStructureIssues,
  RUNNABLE_FIRST_RULE,
  withOverBudget,
} from "./chunk-plan.js";
import { replanPrompt } from "./replan-prompt.js";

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

const planChunk = (id: string): PlanChunk => ({
  id,
  title: `Chunk ${id}`,
  intent: "Adds something.",
  files: ["a"],
  estLines: 80,
  dependsOn: [],
  verify: "npm test",
  status: "pending",
  attempts: [],
  boilerplate: false,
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

describe("checkBudget", () => {
  const budget = defaultConfig("custom").budget; // 30 / 70 / 150

  it("flags chunks over budget, with a higher limit for boilerplate, and chunks that change nothing", () => {
    const chunks = [
      chunk("001", ["a"]),
      chunk("002", ["b"], { boilerplate: true }),
      chunk("003", ["c"]),
      chunk("004", ["d"]),
      chunk("005", ["e"], { boilerplate: true }),
    ];
    const check = checkBudget(chunks, [70, 150, 71, 0, 160], budget);
    expect(check.empty).toEqual(["Chunk 004 changes nothing; drop it or merge it into a neighbour."]);
    expect(check.oversize).toEqual([
      {
        id: "003",
        lines: 71,
        limit: 70,
        message:
          "Chunk 003 changes 71 lines, over its budget of 70. Split it into smaller chunks, or mark it boilerplate if it is only scaffolding, config or data (limit 150).",
      },
      {
        id: "005",
        lines: 160,
        limit: 150,
        message: "Chunk 005 changes 160 lines, over its budget of 150. Split it into smaller chunks.",
      },
    ]);
    expect(budgetIssues(chunks, [70, 150, 71, 0, 160], budget)).toEqual([
      ...check.empty,
      ...check.oversize.map((o) => o.message),
    ]);
  });

  it("allows small chunks under the target minimum", () => {
    expect(checkBudget([chunk("001", ["a"])], [3], budget)).toEqual({ empty: [], oversize: [] });
  });
});

describe("oversizeWarning", () => {
  it("names each chunk over budget with its size and limit", () => {
    expect(oversizeWarning([{ id: "019", lines: 328, limit: 70 }])).toBe(
      "Chunk 019 (328 lines, budget 70) is over the line budget, so it is bigger than usual.",
    );
    expect(
      oversizeWarning([
        { id: "011", lines: 79, limit: 70 },
        { id: "026", lines: 159, limit: 150 },
      ]),
    ).toBe(
      "Chunks 011 (79 lines, budget 70), 026 (159 lines, budget 150) are over the line budget, so they are bigger than usual.",
    );
  });
});

describe("withOverBudget", () => {
  it("sets the limit a chunk goes over, and clears it when the chunk is within budget", () => {
    const base = planChunk("001");
    expect(withOverBudget(base, 70).overBudget).toBe(70);
    expect(withOverBudget({ ...base, overBudget: 70 }, undefined)).toEqual(base);
    expect("overBudget" in withOverBudget({ ...base, overBudget: 70 }, undefined)).toBe(false);
  });
});

describe("chunkIdAt", () => {
  it("zero-pads chunk numbers", () => {
    expect([0, 9, 99].map(chunkIdAt)).toEqual(["001", "010", "100"]);
  });
});

describe("chunk titles", () => {
  it("asks every chunker prompt for a title that names the chunk's purpose, since users see it instead of the number", () => {
    expect(CHUNK_TITLE_RULE).toMatch(/main purpose/);
    expect(CHUNK_TITLE_RULE).toMatch(/no chunk number/);
    expect(chunkPlanPrompt([]).system).toContain(CHUNK_TITLE_RULE);
    expect(replanPrompt({ done: [], remaining: [], affected: [] }).system).toContain(CHUNK_TITLE_RULE);
    expect(alternativePrompt.system).toContain(CHUNK_TITLE_RULE);
  });
});

describe("runnable entry points first", () => {
  const input = {
    spec: "A debate site.",
    project: "package.json",
    answerKey: [{ path: "src/server.ts", content: "listen();\n" }],
    budget: defaultConfig().budget,
  };
  const firstMessage = (extra: object) => chunkPlanPrompt(["src/server.ts"]).render({ ...input, ...extra })[0]?.content;

  it("tells the chunker and the re-planner to deliver the entry point early and wire features into it", () => {
    expect(RUNNABLE_FIRST_RULE).toMatch(/earliest chunk/);
    expect(RUNNABLE_FIRST_RULE).toMatch(/Adapters, providers/);
    expect(RUNNABLE_FIRST_RULE).toMatch(/verify only runs commands and files that exist/);
    expect(chunkPlanPrompt([]).system).toContain(RUNNABLE_FIRST_RULE);
    expect(replanPrompt({ done: [], remaining: [], affected: [] }).system).toContain(RUNNABLE_FIRST_RULE);
    expect(alternativePrompt.system).toMatch(/Keep the project runnable/);
  });

  it("names the entry points the answer key creates, with the script that runs each", () => {
    const entryPoints = [
      { path: "src/server.ts", packageJson: "package.json", script: "dev", command: "tsx watch src/server.ts" },
    ];
    expect(firstMessage({ entryPoints })).toContain(
      "Entry points the project's scripts run that don't exist yet:\n- src/server.ts: run by the \"dev\" script in package.json (tsx watch src/server.ts)",
    );
    expect(firstMessage({})).not.toContain("Entry points");
  });
});
