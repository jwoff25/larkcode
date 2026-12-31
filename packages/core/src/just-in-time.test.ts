import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { ANSWER_KEY_REF, ANSWER_KEY_STAGE_REF_PREFIX, PREFETCH_REF_PREFIX } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { LLD_CHANGES_RULE } from "./changes-only.js";
import { MAX_CHUNK_GENERATE_ROUNDS } from "./chunk-generate.js";
import type { DeliveryEvent } from "./chunk-writer.js";
import { nextChunk } from "./delivery.js";
import { lldIssues, outlineIssues, outlineOutputSchema, outlinePrompt, repairOutlineChunks } from "./outline-plan.js";
import { type PlanningEvent, planSession } from "./planning.js";
import { canPrefetchNextChunk, isPrefetchUsable, type PrefetchBase, prefetchNextChunk } from "./prefetch.js";
import { fixChunk } from "./reject.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import { HARNESS_FILES } from "./store.js";
import {
  alternativeReply,
  deliveryModels,
  explanationReply,
  filesReply,
  item,
  justInTimeProject,
  LLD_DESIGN,
  MAIN,
  OUTLINE,
  outlined,
  presentChunk,
  reconcileModels,
  SUM_V1,
  TEST,
} from "./test-fixtures.js";
import { git, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = process.env;
const readProjectFile = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");

const CHUNK_1 = filesReply({ "src/sum.mjs": SUM_V1 });
const CHUNK_2 = filesReply({ "src/main.mjs": MAIN, "test.mjs": TEST });
const EXPLAIN_1 = explanationReply("src/sum.mjs", 1, true);
const EXPLAIN_2 = explanationReply("src/main.mjs", 2, false);

describe("just-in-time planning", () => {
  it("outlines the plan in one chunker call, with no answer key, stage refs or builds", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    const plan = await store.readPlan();

    expect(plan.chunks.map((c) => [c.id, c.files, c.estLines, c.status])).toEqual([
      ["001", ["src/sum.mjs"], 2, "pending"],
      ["002", ["src/main.mjs", "test.mjs"], 2, "pending"],
    ]);
    expect(plan.chunks[1]?.items?.map((i) => i.name)).toEqual(["total", "total adds numbers"]);
    const answerKey = await store.readAnswerKey();
    expect(answerKey).toMatchObject({ chunking: "just-in-time", files: [], stages: [], sha: answerKey.baseSha });
    expect(git(root, "for-each-ref", ANSWER_KEY_REF, ANSWER_KEY_STAGE_REF_PREFIX)).toBe("");
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "001" });
  });

  it("writes the Low Level Design next to the plan, and clears it when the plan is redone", async () => {
    const { store } = await justInTimeProject(await tempDir());
    const lld = await store.readText(HARNESS_FILES.lld);

    expect(lld).toMatch(/^# Word counter\n\n_Low Level Design \(LLD\)_/);
    for (const heading of ["## Overview", "## File structure", "## Diagrams", "## Data schemas"]) {
      expect(lld).toContain(heading);
    }
    expect(lld).toContain("### Figure 2: Summing");
  });

  it("sends outline problems back to the chunker until the plan follows the order rules", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await store.writeCursor({ ...(await store.readCursor()), phase: "PLAN_REVIEW", chunkId: null });
    const typesFirst = {
      design: LLD_DESIGN,
      chunks: [
        outlined("001", ["src/types.mjs"], [item("STATUS", "src/types.mjs", { kind: "constant" })]),
        ...OUTLINE.chunks.slice(1).map((c) => ({ ...c, id: "002" })),
      ],
    };
    const chunker = scriptedProvider([JSON.stringify(typesFirst), JSON.stringify(OUTLINE)]);
    const events: PlanningEvent[] = [];

    await planSession(root, {
      providerFor: () => chunker.provider,
      env,
      feedback: "split it differently",
      onProgress: (e) => events.push(e),
    });

    expect(events.map((e) => e.type)).toEqual(["plan-outlining"]);
    expect(chunker.requests[1]?.messages.at(-1)?.content).toMatch(/constant STATUS in src\/types\.mjs must be used/);
    expect(chunker.requests[0]?.messages.at(-1)?.content).toContain("split it differently");
    expect((await store.readPlan()).chunks).toHaveLength(2);
  });
});

describe("feedback on the LLD", () => {
  it("is answered with corrections to the outline, unless the user edited the LLD", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await store.writeCursor({ ...(await store.readCursor()), phase: "PLAN_REVIEW", chunkId: null });
    const [first, ...rest] = OUTLINE.chunks;
    if (!first) throw new Error("the outline has no chunks");
    const added = {
      ...first,
      id: "009",
      title: "Greet first",
      files: ["src/greet.mjs"],
      dependsOn: [],
      items: [item("greet", "src/greet.mjs")],
    };
    const correction = { changes: [{ path: "/chunks/0", action: "insert", value: JSON.stringify(added) }] };
    const chunker = scriptedProvider([
      JSON.stringify({ ...OUTLINE, design: { ...OUTLINE.design, overview: "One module. ".repeat(200) } }),
      JSON.stringify(correction),
      JSON.stringify(OUTLINE),
    ]);
    const options = { providerFor: () => chunker.provider, env };
    await planSession(root, { ...options, feedback: "start again", fresh: true });

    await planSession(root, { ...options, feedback: "greet people first" });

    expect(chunker.requests[1]?.json?.name).toBe("chunk_plan_repair");
    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("Their feedback: greet people first");
    const { chunks } = await store.readPlan();
    expect(chunks.map((c) => c.title)).toEqual(["Greet first", first.title, ...rest.map((c) => c.title)]);
    expect(chunks.map((c) => c.id)).toEqual(["001", "002", "003"]);
    expect(chunks[2]?.dependsOn).toEqual(["002"]);

    await store.writeText(HARNESS_FILES.lld, `${await store.readText(HARNESS_FILES.lld)}\nUSER EDIT\n`);
    await planSession(root, { ...options, feedback: "back to two" });

    expect(chunker.requests[2]?.json?.name).toBe("chunk_plan");
    expect(chunker.requests[2]?.messages[0]?.content).toContain("USER EDIT");
  });
});

describe("a fresh plan after starting over", () => {
  it("is written from the design alone, with the user's note, never shown the old plan", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await store.writeCursor({ ...(await store.readCursor()), phase: "PLAN_REVIEW", chunkId: null });
    const chunker = scriptedProvider([JSON.stringify(OUTLINE)]);

    await planSession(root, { providerFor: () => chunker.provider, env, feedback: "bigger chunks", fresh: true });

    const prompt = chunker.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("wants a completely new one, written from scratch");
    expect(prompt).toContain("Their instructions for it: bigger chunks");
    expect(prompt).not.toContain("The current LLD");
    expect(prompt).not.toContain('"id":"001"');
    expect(await store.readCursor()).toMatchObject({ phase: "PLAN_REVIEW" });
  });
});

describe("lldIssues", () => {
  it("rejects whole functions and asks for the architecture and a flow, except for a quick change", () => {
    const longBlock = `\`\`\`ts\n${Array.from({ length: 16 }, (_, i) => `line${i}();`).join("\n")}\n\`\`\``;
    const design = { ...LLD_DESIGN, overview: longBlock, diagrams: [] };
    expect(lldIssues(LLD_DESIGN, true)).toEqual([]);
    expect(lldIssues(design, true).map((i) => i.message)).toEqual([
      expect.stringMatching(/^a 16-line code block is too long for the LLD/),
      "the LLD needs an architecture diagram first",
      "the LLD needs a UML sequence, activity or state diagram for each user flow",
    ]);
    expect(lldIssues(design, false)).toHaveLength(1);
  });

  it("asks for diagrams only when the whole plan is bigger than a small change", () => {
    const accepts = (project: "new" | "existing", ...estLines: number[]) => {
      const chunks = estLines.map((lines, i) => ({
        ...outlined(`00${i + 1}`, [`src/${i}.ts`], [item(`f${i}`, `src/${i}.ts`)]),
        estLines: lines,
      }));
      const outline = { design: { ...LLD_DESIGN, diagrams: [] }, chunks };
      return { new: outlineOutputSchema([]), existing: outlineOutputSchema(["src/app.ts"]) }[project].safeParse(outline)
        .success;
    };
    expect(accepts("new", 5)).toBe(true);
    expect(accepts("new", 100, 100)).toBe(true);
    expect(accepts("new", 100, 101)).toBe(false);
    // Work in an existing project may change neither its architecture nor its flows.
    expect(accepts("existing", 100, 101)).toBe(true);
  });

  it("has the LLD of an existing project describe only what changes", () => {
    const input = {
      spec: "# Cache",
      project: "(files)",
      budget: { targetMin: 30, targetMax: 70, boilerplateMax: 200 },
    };
    const request = (paths: string[]) => outlinePrompt(paths).render(input)[0]?.content;
    expect(request(["package.json", "src/app.ts"])).toContain(LLD_CHANGES_RULE);
    expect(request(["package.json", "README.md"])).not.toContain(LLD_CHANGES_RULE);
  });
});

describe("outlineIssues", () => {
  it("accepts support items that the same chunk's code uses, and changes to what exists", () => {
    const chunks = [
      outlined(
        "001",
        ["src/room.ts", "package.json"],
        [
          item("RoomStatus", "src/room.ts", { kind: "type", usedBy: "createRoom" }),
          item("createRoom", "src/room.ts"),
          item("scripts.dev", "package.json", { kind: "script", action: "change" }),
        ],
      ),
      outlined("002", ["src/room.ts"], [item("RoomStatus", "src/room.ts", { kind: "type", action: "change" })]),
    ];
    expect(outlineIssues(chunks, ["package.json"])).toEqual([]);
  });

  it("rejects front-loaded types, changes to nothing, files without items and boilerplate code", () => {
    const chunks = [
      outlined(
        "001",
        ["src/types.ts", "src/server.ts"],
        [
          item("RoomStatus", "src/types.ts", { kind: "type" }),
          item("Side", "src/types.ts", { kind: "type", usedBy: "nothingHere" }),
        ],
        { boilerplate: true },
      ),
      outlined("003", ["src/a.ts"], [item("a", "src/a.ts", { action: "change" })], { dependsOn: ["003"] }),
    ];
    expect(outlineIssues(chunks, []).map((i) => i.message)).toEqual([
      expect.stringMatching(/is marked boilerplate but has program code \(src\/types\.ts, src\/server\.ts\)/),
      "chunk 001 lists src/server.ts but no item says what it adds there",
      expect.stringMatching(/^type RoomStatus in src\/types\.ts must be used by code in chunk 001/),
      expect.stringMatching(/^type Side in src\/types\.ts must be used by code in chunk 001/),
      "chunk 2 must have id 002",
      "chunk 002 can only depend on earlier chunks",
      "chunk 002 changes a in src/a.ts, which nothing before it adds; use action add",
    ]);
  });
});

describe("repairOutlineChunks", () => {
  it("fixes the mistakes that have one obvious fix, so they don't cost another outline", () => {
    const chunks = [
      outlined(
        "005",
        ["src/types.ts", "src/server.ts", "src/unused.ts"],
        [
          item("RoomStatus", "src/types.ts", { kind: "type" }),
          item("startServer", "src/server.ts", { action: "change" }),
          item("route", "src/routes.ts"),
        ],
        { boilerplate: true, dependsOn: ["009"] },
      ),
      outlined("009", ["src/server.ts"], [item("startServer", "src/server.ts")], { dependsOn: ["005", "009"] }),
    ];

    const repaired = repairOutlineChunks(chunks, []);

    expect(repaired).toEqual([
      outlined(
        "001",
        ["src/types.ts", "src/server.ts", "src/routes.ts"],
        [
          item("RoomStatus", "src/types.ts", { kind: "type", usedBy: "startServer" }),
          item("startServer", "src/server.ts"),
          item("route", "src/routes.ts"),
        ],
        { title: "Chunk 005", intent: "Adds piece 005." },
      ),
      outlined("002", ["src/server.ts"], [item("startServer", "src/server.ts", { action: "change" })], {
        dependsOn: ["001"],
        title: "Chunk 009",
        intent: "Adds piece 009.",
      }),
    ]);
    expect(outlineIssues(repaired, [])).toEqual([]);
  });

  it("leaves a support item alone in its chunk for the model, since only it knows where the item belongs", () => {
    const chunks = [outlined("001", ["src/types.ts"], [item("STATUS", "src/types.ts", { kind: "constant" })])];

    expect(repairOutlineChunks(chunks, [])).toEqual(chunks);
    expect(outlineIssues(chunks, [])).toHaveLength(1);
  });

  it("keeps env files and drops items in .harness/, so a private file doesn't cost another outline", () => {
    const chunks = [
      outlined(
        "001",
        ["src/server.ts", ".harness/notes.md", ".env", ".env.example"],
        [
          item("startServer", "src/server.ts"),
          item("notes", ".harness/notes.md", { kind: "config", usedBy: "startServer" }),
          item("PORT", ".env", { kind: "config", usedBy: "startServer" }),
          item("PORT", ".env.example", { kind: "config", usedBy: "startServer" }),
        ],
      ),
    ];

    const repaired = repairOutlineChunks(chunks, []);

    expect(repaired[0]?.files).toEqual(["src/server.ts", ".env", ".env.example"]);
    expect(repaired[0]?.items.map((i) => i.file)).toEqual(["src/server.ts", ".env", ".env.example"]);
    expect(outlineIssues(repaired, [])).toEqual([]);
    expect(outlineOutputSchema([]).safeParse({ design: LLD_DESIGN, chunks }).success).toBe(true);
  });

  it("asks the model again when a chunk is nothing but private files", () => {
    const chunks = [outlined("001", [".git/hooks/pre-commit"], [item("hook", ".git/hooks/pre-commit")])];

    const repaired = repairOutlineChunks(chunks, []);

    expect(repaired[0]?.files).toEqual([".git/hooks/pre-commit"]);
    expect(outlineIssues(repaired, []).map((i) => i.message)).toContainEqual(
      expect.stringContaining("only changes .git/hooks/pre-commit, which LarkCode never writes"),
    );
  });

  it("lets an outline with only fixable mistakes through on the first call", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await store.writeCursor({ ...(await store.readCursor()), phase: "PLAN_REVIEW", chunkId: null });
    const misnumbered = { ...OUTLINE, chunks: OUTLINE.chunks.map((c, i) => ({ ...c, id: `00${i + 3}` })) };
    const chunker = scriptedProvider([JSON.stringify(misnumbered)]);

    await planSession(root, { providerFor: () => chunker.provider, env, feedback: "renumber" });

    expect(chunker.requests).toHaveLength(1);
    expect((await store.readPlan()).chunks.map((c) => [c.id, c.dependsOn])).toEqual([
      ["001", []],
      ["002", ["001"]],
    ]);
  });
});

describe("just-in-time delivery", () => {
  it("writes each chunk against the project as it is, checking the build, and never shows one that fails", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    const broken = filesReply({ "src/main.mjs": MAIN.replace("./sum.mjs", "./summ.mjs"), "test.mjs": TEST });
    const { chunker, providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, broken, CHUNK_2]);
    const events: DeliveryEvent[] = [];

    const first = await presentChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });
    expect(first.chunk).toMatchObject({ id: "001", source: "generated" });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    // The chunker sees the chunk's items and what later chunks will add.
    const request = chunker.requests[0]?.messages[0]?.content ?? "";
    expect(request).toContain("- add function sum in src/sum.mjs: Adds sum.");
    expect(request).toContain("- 002 Chunk 002: total (src/main.mjs), total adds numbers (test.mjs)");
    // ...and works from the approved LLD.
    expect(request).toContain("Approved Low Level Design");
    expect(request).toContain("Numbers in, one number out; nothing is stored.");
    await approve(root);

    const second = await presentChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });
    expect(second.chunk.changes.map((c) => c.file)).toEqual(["src/main.mjs", "test.mjs"]);
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
    // The failed build went back to the chunker with the project it failed on; only the fix was shown.
    expect(chunker.requests[2]?.messages.at(-1)?.content).toMatch(
      /^That chunk didn't pass LarkCode's checks:\n- Your diagnosis, from the error and the files you looked at: .*\n- After this chunk the project doesn't build\./,
    );
    expect(chunker.requests[2]?.messages[0]?.content).toContain(`<file path="src/sum.mjs">\n${SUM_V1}`);
    expect(events.map((e) => e.type)).toEqual([
      "chunk-preparing",
      "chunk-rewriting",
      "chunk-building",
      "chunk-explaining",
      "chunk-preparing",
      "chunk-rewriting",
      "chunk-building",
      "chunk-rewrite-failed",
      "chunk-rewriting",
      "chunk-building",
      "chunk-explaining",
    ]);
    await approve(root);
    expect(await store.readCursor()).toMatchObject({ phase: "DONE" });
  });

  it("applies small edits, and sends a file the project already shows only once", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "sum.mjs"), "// Mine, keep me.\nexport const one = 1;\n");
    const edited = {
      files: [
        {
          path: "src/sum.mjs",
          edits: [{ find: "export const one = 1;\n", replace: `export const one = 1;\n${SUM_V1}` }],
        },
      ],
    };
    const { chunker, providerFor } = deliveryModels([EXPLAIN_1], [edited]);

    await presentChunk(root, { providerFor, env });

    expect(await readProjectFile(root, "src/sum.mjs")).toBe(`// Mine, keep me.\nexport const one = 1;\n${SUM_V1}`);
    const request = chunker.requests[0]?.messages[0]?.content ?? "";
    expect(request.split("// Mine, keep me.")).toHaveLength(2);
    expect(request).toContain("src/sum.mjs is shown above, in the project as it is now.");
  });

  it("names a lockfile the chunk lists without sending its contents", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await writeFile(join(root, "package-lock.json"), '{"lockfileVersion": 3, "packages": {"left-pad": {}}}\n');
    const plan = await store.readPlan();
    const chunks = plan.chunks.map((c, i) => (i === 0 ? { ...c, files: [...c.files, "package-lock.json"] } : c));
    await store.writePlan({ ...plan, chunks });
    const { chunker, providerFor } = deliveryModels(
      [EXPLAIN_1],
      [{ files: [{ path: "src/sum.mjs", content: SUM_V1 }] }],
    );

    await nextChunk(root, { providerFor, env });

    const request = chunker.requests[0]?.messages[0]?.content ?? "";
    expect(request).toContain("package-lock.json exists. A tool writes it");
    expect(request).not.toContain("left-pad");
  });

  it("sends back a chunk that breaks an existing test, though it changes no test, and lets it update that test", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "sum.mjs"), "export const one = 1;\n");
    const oneTest = 'import { one } from "./src/sum.mjs";\nif (one !== 1) throw new Error("one is wrong");\n';
    await writeFile(join(root, "test.mjs"), oneTest);
    const breaks = filesReply({ "src/sum.mjs": `export const one = 2;\n${SUM_V1}` });
    const updatesTest = { files: [{ path: "test.mjs", edits: [{ find: "one !== 1", replace: "one !== 2" }] }] };
    const { chunker, providerFor } = deliveryModels([EXPLAIN_1], [breaks, updatesTest]);

    await presentChunk(root, { providerFor, env });

    expect(chunker.requests.at(-1)?.messages.at(-1)?.content).toContain("After this chunk the tests fail");
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(`export const one = 2;\n${SUM_V1}`);
    expect(await readProjectFile(root, "test.mjs")).toContain("one !== 2");
  });

  it("shows the attempt that got furthest, marked as failing, when no attempt builds", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    const broken = filesReply({ "src/sum.mjs": 'import "./missing.mjs";\n' });
    const { providerFor } = deliveryModels([EXPLAIN_1], Array(MAX_CHUNK_GENERATE_ROUNDS).fill(broken));
    const events: DeliveryEvent[] = [];

    await nextChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });

    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect(await readFile(join(root, "src", "sum.mjs"), "utf8")).toBe('import "./missing.mjs";\n');
    expect(events.find((e) => e.type === "chunk-unchecked")).toMatchObject({
      message: expect.stringContaining("LarkCode is showing the attempt that got furthest instead of stopping."),
    });
  });

  it("keeps a chunk whose build fails only the way it already failed before it, without asking again", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "zz-legacy.mjs"), 'throw new Error("legacy is broken");\n');
    const { chunker, providerFor } = deliveryModels([EXPLAIN_1], [CHUNK_1]);
    const events: DeliveryEvent[] = [];

    const first = await presentChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });

    expect(first.chunk.id).toBe("001");
    expect(chunker.requests).toHaveLength(1);
    const preExisting = events.find((e) => e.type === "chunk-preexisting-failure");
    expect(preExisting && "message" in preExisting ? preExisting.message : "").toMatch(
      /^The build already failed the same way before this chunk, so LarkCode didn't count it against the chunk\. The build command .* failed \(exit code 1\): Error: legacy is broken$/,
    );
    // Both runs are in the log, with how long they took: the chunk's, then the base's.
    const checkRuns = (await store.readLog()).filter((e) => e.type === "check");
    expect(checkRuns.map((e) => [e.step, e.exitCode])).toEqual([
      ["build", 1],
      ["build", 1],
    ]);
  });

  it("sends back only the failures a chunk adds when the build already failed before it", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "zz-legacy.mjs"), 'throw new Error("legacy is broken");\n');
    const broken = filesReply({ "src/sum.mjs": 'throw new Error("sum is broken");\n' });
    const { chunker, providerFor } = deliveryModels([EXPLAIN_1], [broken, CHUNK_1]);

    await presentChunk(root, { providerFor, env });

    const feedback = chunker.requests[1]?.messages.at(-1)?.content ?? "";
    expect(feedback).toContain(
      "New failures (the others were already there before this chunk; leave them):\nError: sum is broken\n",
    );
  });

  it("sends back a constant the chunk adds but doesn't use, and keeps a building attempt if it never stops", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const early = filesReply({ "src/sum.mjs": `${SUM_V1}export const MAX_TERMS = 10;\n` });
    const { chunker, providerFor } = deliveryModels([EXPLAIN_1], Array(MAX_CHUNK_GENERATE_ROUNDS).fill(early));
    const events: DeliveryEvent[] = [];

    const first = await presentChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });

    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain(
      "MAX_TERMS (const in src/sum.mjs) is new in this chunk but no code in the chunk uses it.",
    );
    expect(events.at(-2)).toEqual({
      type: "chunk-unused-support",
      message: "This chunk adds MAX_TERMS before any of its code uses it; LarkCode kept it because it builds.",
    });
    expect(first.chunk.id).toBe("001");
  });

  it("sends back a new file nothing uses, and lets the chunker wire it into an existing file the chunk doesn't list", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "main.mjs"), "export const run = () => 0;\n");
    const wiredMain = 'import { sum } from "./sum.mjs";\nexport const run = () => sum(0, 0);\n';
    const { chunker, providerFor } = deliveryModels(
      [EXPLAIN_1],
      [CHUNK_1, filesReply({ "src/sum.mjs": SUM_V1, "src/main.mjs": wiredMain })],
    );

    const first = await presentChunk(root, { providerFor, env });

    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain(
      "src/sum.mjs is new in this chunk, but nothing in the project uses it, so the user can't try it.",
    );
    expect(first.chunk.changes.map((change) => change.file).sort()).toEqual(["src/main.mjs", "src/sum.mjs"]);
    expect(await readProjectFile(root, "src/main.mjs")).toBe(wiredMain);
  });

  it("keeps a building chunk whose new file the chunker never wires in, and says so", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "main.mjs"), "export const run = () => 0;\n");
    const { providerFor } = deliveryModels([EXPLAIN_1], Array(MAX_CHUNK_GENERATE_ROUNDS).fill(CHUNK_1));
    const events: DeliveryEvent[] = [];

    const first = await presentChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });

    expect(events.find((e) => e.type === "chunk-unwired")).toEqual({
      type: "chunk-unwired",
      message:
        "Nothing in the project uses src/sum.mjs yet, so it can't be tried by hand until a later chunk wires it " +
        "in. LarkCode kept the chunk because it builds.",
    });
    expect(first.chunk.id).toBe("001");
  });

  it("goes straight to the next chunk after a change of direction, logging it in the spec instead of re-planning", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    const { providerFor } = deliveryModels([EXPLAIN_1], [CHUNK_1]);
    await presentChunk(root, { providerFor, env });
    await writeFile(join(root, "src", "sum.mjs"), "export const add = (a, b) => a + b;\n");
    const { reconcile } = reconcileModels([
      {
        items: [
          {
            hunks: ["h1"],
            category: "direction-change",
            summary: "Renames sum to add.",
            confidence: 0.9,
            specChange: "The adding function is called add.",
          },
        ],
      },
    ]);

    const approval = await approve(root, { reconcile });

    expect(approval).toMatchObject({ approved: "chunk", replanning: false, nextChunk: { id: "002" } });
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
    expect(await store.readText("spec.md")).toContain(
      '- **Changed during "Chunk 001"**: The adding function is called add.',
    );
  });
});

describe("prefetchNextChunk", () => {
  it("writes the next chunk while the current one waits, and nextChunk uses it without asking the models again", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    const { chunker, explainer, providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    await presentChunk(root, { providerFor, env });

    const prefetched = await prefetchNextChunk(root, { providerFor, env });

    expect(prefetched).toMatchObject({ outcome: "prefetched", chunk: { id: "002" } });
    expect(await store.tryReadPrefetch("002")).toMatchObject({ chunkId: "002", chunk: { source: "generated" } });
    expect(git(root, "for-each-ref", "--format=%(refname)", PREFETCH_REF_PREFIX)).toBe(`${PREFETCH_REF_PREFIX}002`);
    // The working tree still shows only chunk 001.
    await expect(readProjectFile(root, "src/main.mjs")).rejects.toThrow();
    expect(await prefetchNextChunk(root, { providerFor, env })).toEqual({
      outcome: "not-needed",
      reason: "already-prefetched",
    });

    await approve(root);
    const events: DeliveryEvent[] = [];
    const second = await presentChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });

    expect(events.map((e) => e.type)).toEqual(["chunk-preparing"]);
    expect(second.chunk).toMatchObject({ id: "002", source: "generated", summary: "Adds code to src/main.mjs." });
    expect(git(root, "rev-parse", `${second.chunk.appliedSha}^`)).toBe(second.chunk.baseSha);
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
    expect(chunker.requests).toHaveLength(2);
    expect(explainer.requests).toHaveLength(2);
    expect(await store.tryReadPrefetch("002")).toBeUndefined();
    expect(git(root, "for-each-ref", PREFETCH_REF_PREFIX)).toBe("");
  });

  it("shows a checked chunk whose explanation never comes out right with the parts that did", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const broken = JSON.stringify({ ...JSON.parse(EXPLAIN_1), next: "main", fileSummaries: [{ file: 1 }] });
    const { chunker, providerFor } = deliveryModels([broken, broken, broken, "no", "no", "no"], [CHUNK_1]);

    const { chunk } = await presentChunk(root, { providerFor, env });

    expect(chunk).toMatchObject({
      id: "001",
      summary: "Adds code to src/sum.mjs.",
      next: { title: expect.any(String) },
    });
    expect(chunk.annotations).toHaveLength(1);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(chunker.requests).toHaveLength(1);
  });

  it("shows it with what the chunk is for when there is nothing to keep", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { providerFor } = deliveryModels(Array(6).fill("not JSON"), [CHUNK_1]);

    const { chunk } = await presentChunk(root, { providerFor, env });

    expect(chunk).toMatchObject({ id: "001", annotations: [], summary: expect.stringMatching(/\w/) });
  });

  it("keeps the chunk when the user approves the current one while it is being written", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker, explainer, providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    await presentChunk(root, { providerFor, env });
    let base: PrefetchBase | undefined;
    const approvingMeanwhile = (role: Parameters<typeof providerFor>[0]): ModelProvider => {
      const provider = providerFor(role);
      if (role !== "explainer") return provider;
      return {
        ...provider,
        generateText: async (request) => {
          await approve(root);
          return provider.generateText(request);
        },
      };
    };

    const prefetched = await prefetchNextChunk(root, {
      providerFor: approvingMeanwhile,
      env,
      onStarted: (started) => {
        base = started;
      },
    });

    expect(prefetched).toMatchObject({ outcome: "prefetched", chunk: { id: "002" } });
    if (!base) throw new Error("the prefetch never said what it was written on");
    expect(await isPrefetchUsable(root, base)).toBe(true);
    const second = await presentChunk(root, { providerFor, env });
    expect(second.chunk.id).toBe("002");
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
    expect(chunker.requests).toHaveLength(2);
    expect(explainer.requests).toHaveLength(2);
  });

  it("moves the chunk onto a fix to the current one, with no model, and shows it once approved", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const models = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    await presentChunk(root, { providerFor: models.providerFor, env });
    await prefetchNextChunk(root, { providerFor: models.providerFor, env });
    await fixChunk(root, { problem: "Texts should be added as numbers" });
    const fixedSum = "export const sum = (a, b) => Number(a) + Number(b);\n";
    const fixing = deliveryModels([EXPLAIN_1], [alternativeReply(fixedSum)]);
    await presentChunk(root, { providerFor: fixing.providerFor, env });

    const none = deliveryModels([], []);
    const moved = await prefetchNextChunk(root, { providerFor: none.providerFor, env });

    expect(moved).toMatchObject({ outcome: "prefetched", chunk: { id: "002" } });
    await approve(root);
    const second = await presentChunk(root, { providerFor: none.providerFor, env });
    expect(second.chunk).toMatchObject({ id: "002", summary: "Adds code to src/main.mjs." });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(fixedSum);
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
    expect(none.chunker.requests).toHaveLength(0);
    expect(none.explainer.requests).toHaveLength(0);
  });

  it("has the explanation of a fixed chunk corrected, with its notes where their code is now", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const models = deliveryModels([EXPLAIN_1], [CHUNK_1]);
    await presentChunk(root, { providerFor: models.providerFor, env });
    await fixChunk(root, { problem: "Say what it is for" });
    const fixing = deliveryModels([EXPLAIN_1], [alternativeReply(`// Adds numbers.\n${SUM_V1}`)]);

    await presentChunk(root, { providerFor: fixing.providerFor, env });

    const asked = fixing.explainer.requests[0]?.messages[0]?.content;
    expect(asked).toContain("Correct the explanation where the fix makes it wrong");
    expect(asked).toContain('"range":{"startLine":2,"endLine":2}');
    expect(asked).toContain("+// Adds numbers.");
    expect(asked).toMatch(/^\/fileSummaries\/0: \{"file":"src\/sum\.mjs","summary":"[^"]+","before":null\}$/m);
    expect(models.explainer.requests[0]?.messages[0]?.content).not.toContain("Correct the explanation");
  });

  it("has the model settle only the lines that the fix and the chunk both changed", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const doubled = `${SUM_V1}export const double = (a) => sum(a, a);\n`;
    const next = filesReply({ "src/sum.mjs": doubled, "src/main.mjs": MAIN, "test.mjs": TEST });
    const models = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, next]);
    await presentChunk(root, { providerFor: models.providerFor, env });
    await prefetchNextChunk(root, { providerFor: models.providerFor, env });
    await fixChunk(root, { problem: "Texts should be added as numbers" });
    const fixedSum = "export const sum = (a, b) => Number(a) + Number(b);\n";
    const fixing = deliveryModels([EXPLAIN_1], [alternativeReply(fixedSum)]);
    await presentChunk(root, { providerFor: fixing.providerFor, env });

    const both = `${fixedSum}export const double = (a) => sum(a, a);\n`;
    const settling = deliveryModels([EXPLAIN_2], [{ clashes: [{ number: 1, lines: both }] }]);
    const moved = await prefetchNextChunk(root, { providerFor: settling.providerFor, env });

    expect(moved).toMatchObject({ outcome: "prefetched", chunk: { id: "002" } });
    const [asked, ...more] = settling.chunker.requests;
    expect(more).toEqual([]);
    expect(asked?.json?.name).toBe("merge_clashes");
    expect(asked?.messages[0]?.content).toContain(`<with_the_fix>\n${fixedSum}</with_the_fix>`);
    expect(asked?.messages[0]?.content).toContain(`<in_the_next_chunk>\n${doubled}</in_the_next_chunk>`);
    await approve(root);
    await presentChunk(root, { providerFor: settling.providerFor, env });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(both);
  });

  it("writes the chunk afresh when it no longer passes on top of the fix", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const models = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    await presentChunk(root, { providerFor: models.providerFor, env });
    await prefetchNextChunk(root, { providerFor: models.providerFor, env });
    await fixChunk(root, { problem: "It should count from one" });
    const fixing = deliveryModels([EXPLAIN_1], [alternativeReply("export const sum = (a, b) => a + b + 1;\n")]);
    await presentChunk(root, { providerFor: fixing.providerFor, env });

    const test = TEST.replace("!== 6", "!== 9");
    const again = deliveryModels([EXPLAIN_2], [filesReply({ "src/main.mjs": MAIN, "test.mjs": test })]);
    const written = await prefetchNextChunk(root, { providerFor: again.providerFor, env });

    expect(written).toMatchObject({ outcome: "prefetched", chunk: { id: "002" } });
    expect(again.chunker.requests).toHaveLength(1);
  });

  it("keeps the chunk when the current one is sent back to be fixed while it is being written", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    const { providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    await presentChunk(root, { providerFor, env });
    const fixingMeanwhile = (role: Parameters<typeof providerFor>[0]): ModelProvider => {
      const provider = providerFor(role);
      if (role !== "explainer") return provider;
      return {
        ...provider,
        generateText: async (request) => {
          await fixChunk(root, { problem: "It crashes" });
          return provider.generateText(request);
        },
      };
    };

    const prefetched = await prefetchNextChunk(root, { providerFor: fixingMeanwhile, env });

    expect(prefetched).toMatchObject({ outcome: "prefetched" });
    expect(await store.tryReadPrefetch("002")).toBeDefined();
  });

  it("isn't worth waiting for once the user has edited the project and approved", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    await presentChunk(root, { providerFor, env });
    const bases: PrefetchBase[] = [];
    await prefetchNextChunk(root, { providerFor, env, onStarted: (started) => bases.push(started) });
    const [base] = bases;
    if (!base) throw new Error("the prefetch never said what it was written on");
    // Still under review: nothing is decided yet, so it goes on.
    expect(await isPrefetchUsable(root, base)).toBe(true);
    await approve(root);
    expect(await isPrefetchUsable(root, base)).toBe(true);
    expect(await isPrefetchUsable(root, { ...base, planChunk: { ...base.planChunk, title: "Another" } })).toBe(false);

    await writeFile(join(root, "src", "sum.mjs"), `// Adds.\n${SUM_V1}`);

    expect(await isPrefetchUsable(root, base)).toBe(false);
  });

  it("isn't written again in the background for a chunk kept when the user went back", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker, explainer, providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    await presentChunk(root, { providerFor, env });
    await prefetchNextChunk(root, { providerFor, env });
    await approve(root);
    await presentChunk(root, { providerFor, env });

    await back(root);

    expect(await canPrefetchNextChunk(root)).toBe(false);
    await approve(root);
    const second = await presentChunk(root, { providerFor, env });
    expect(second).toMatchObject({ planChunk: { id: "002" }, isNew: true });
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
    expect(chunker.requests).toHaveLength(2);
    expect(explainer.requests).toHaveLength(2);
  });

  it("survives files a tool rewrote while the user tried the chunk, and leaves them as they are", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker, providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    await presentChunk(root, { providerFor, env });
    await prefetchNextChunk(root, { providerFor, env });
    await writeFile(join(root, "package-lock.json"), "{}\n");
    await writeFile(join(root, "next-env.d.ts"), "// written by next dev\n");

    // Approving asks no model to review them, and the next chunk is there at once.
    await approve(root);
    const second = await presentChunk(root, { providerFor, env });

    expect(second.chunk.id).toBe("002");
    expect(chunker.requests).toHaveLength(2);
    expect(await readProjectFile(root, "package-lock.json")).toBe("{}\n");
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
  });

  it("is thrown away when the user changes the project before moving on", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    const rewritten = filesReply({ "src/main.mjs": `// Totals.\n${MAIN}`, "test.mjs": TEST });
    const { chunker, providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2, EXPLAIN_2], [CHUNK_1, CHUNK_2, rewritten]);
    await presentChunk(root, { providerFor, env });
    await prefetchNextChunk(root, { providerFor, env });
    await writeFile(join(root, "src", "sum.mjs"), `// Adds.\n${SUM_V1}`);
    await store.writeCursor({ ...(await store.readCursor()), phase: "GENERATE_CHUNK", chunkId: "002" });

    const second = await presentChunk(root, { providerFor, env });

    expect(chunker.requests).toHaveLength(3);
    expect(chunker.requests[2]?.messages[0]?.content).toContain("// Adds.");
    expect(await readProjectFile(root, "src/main.mjs")).toBe(`// Totals.\n${MAIN}`);
    expect(second.chunk.id).toBe("002");
  });

  it("says whether there is a next chunk to write ahead, so clients can start it whenever the user is reviewing", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { providerFor } = deliveryModels([EXPLAIN_1, EXPLAIN_2], [CHUNK_1, CHUNK_2]);
    expect(await canPrefetchNextChunk(root)).toBe(false);
    await presentChunk(root, { providerFor, env });

    expect(await canPrefetchNextChunk(root)).toBe(true);
    await prefetchNextChunk(root, { providerFor, env });
    expect(await canPrefetchNextChunk(root)).toBe(false);
  });

  it("does nothing when no chunk is waiting", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker, providerFor } = deliveryModels([], []);
    expect(await prefetchNextChunk(root, { providerFor, env })).toEqual({
      outcome: "not-needed",
      reason: "not-waiting",
    });
    expect(chunker.requests).toEqual([]);
  });
});
