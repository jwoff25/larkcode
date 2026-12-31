import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { type LogicProblem, reviewChunkLogic } from "./logic-review.js";
import {
  diagnosingFixes,
  explanationReply,
  filesReply,
  justInTimeProject,
  presentChunk,
  SUM_V1,
  skippingExplore,
} from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const SUM = "src/sum.mjs";
const WRONG = "export const sum = (a, b) => a - b;\n";
const BUG: LogicProblem = {
  kind: "bug",
  file: SUM,
  quote: "sum = (a, b) =>  a - b",
  problem: "It subtracts.",
  evidence: "sum(1, 2) gives -1.",
};

/** Delivers the first chunk: the chunker answers with `chunks` in order, the reviewer finds `problems` in it. */
async function deliver(root: string, chunks: string[], problems: LogicProblem[] | "fails") {
  const chunker = scriptedProvider(chunks.map((content) => JSON.stringify(filesReply({ [SUM]: content }))));
  const explainer = scriptedProvider([explanationReply(SUM, 1, true)]);
  const reviewer = scriptedProvider([JSON.stringify({ problems })]);
  if (problems === "fails") {
    reviewer.provider.generateText = async () => {
      throw new ProviderRequestError("fake:model", "request failed: overloaded");
    };
  }
  const providers = { explainer: explainer.provider, planner: reviewer.provider };
  const chunkerProvider = diagnosingFixes(skippingExplore(chunker.provider));
  const notes: string[] = [];
  await withActivity(
    (activity) => activity.isNote && notes.push(activity.message),
    () =>
      presentChunk(root, {
        providerFor: (role) => (role === "explainer" || role === "planner" ? providers[role] : chunkerProvider),
        env: process.env,
      }),
  );
  return { chunker, reviewer, notes, code: await readFile(join(root, SUM), "utf8") };
}

/** A project whose chunks start with every design, so that the standard review reads them. */
async function fullProject() {
  const project = await justInTimeProject(await tempDir());
  const config = await project.store.readConfig();
  await project.store.writeConfig({ ...config, chunks: { loop: true, review: true, lean: false } });
  return project;
}

describe("the logic review of a chunk", () => {
  it("shows the reviewer the chunk's code and what comes later, and has the chunker fix a real bug", async () => {
    const { root } = await fullProject();
    const { chunker, reviewer, notes, code } = await deliver(root, [WRONG, SUM_V1], [BUG]);

    const request = reviewer.requests[0]?.messages[0]?.content ?? "";
    expect(request).toContain(`New file. <file path="src/sum.mjs">\n${WRONG}`);
    // Once: the diff of a new file is the same text again.
    expect(request.split(WRONG)).toHaveLength(2);
    expect(request).toContain("Later chunks, not part of this review:");
    const fix = chunker.requests[1]?.messages.at(-1)?.content;
    expect(fix).toContain("Bug in src/sum.mjs, at `sum = (a, b) => a - b`: It subtracts. How it shows: sum(1, 2)");
    expect(fix).toContain("leave the code as it is for any that is wrong");
    expect(notes[0]).toMatch(/^The logic review found a problem in this chunk/);
    expect(code).toBe(SUM_V1);
  });

  it("ignores a bug whose quoted code isn't in the chunk", async () => {
    const { root } = await fullProject();
    const madeUp = [
      { ...BUG, quote: "sum = eval(a)" },
      { ...BUG, quote: "" },
      { ...BUG, file: "src/other.mjs" },
    ];
    const { chunker, code } = await deliver(root, [WRONG], madeUp);
    expect(chunker.requests).toHaveLength(1);
    expect(code).toBe(WRONG);
  });

  it("keeps the chunk as it was when no fix passes the checks", async () => {
    const { root } = await fullProject();
    const broken = 'import "./missing.mjs";\n';
    const missing: LogicProblem = { ...BUG, kind: "missing", quote: "", problem: "No total.", evidence: "Add a total" };
    const { chunker, notes, code } = await deliver(root, [SUM_V1, broken, broken], [missing]);
    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("Missing from the chunk, in src/sum.mjs");
    expect(notes.at(-1)).toContain("didn't pass the checks, so you get the chunk as it was before them");
    expect(notes.at(-1)).toContain("No total.");
    expect(code).toBe(SUM_V1);
  });

  it("goes on without it when the reviewer fails, and skips it when turned off", async () => {
    const first = await fullProject();
    const { notes, code } = await deliver(first.root, [SUM_V1], "fails");
    expect(notes).toEqual([expect.stringMatching(/The logic review of this chunk didn't work \(.*overloaded\)/)]);
    expect(code).toBe(SUM_V1);

    const { root, store } = await fullProject();
    await store.writeConfig({ ...(await store.readConfig()), chunks: { loop: true, review: false, lean: false } });
    expect((await deliver(root, [WRONG], [BUG])).reviewer.requests).toHaveLength(0);
  });
});

describe("the thorough logic review", () => {
  const input = {
    spec: "Add numbers.",
    lld: "",
    chunk: {
      id: "001",
      title: "Sum",
      intent: "Adds two numbers.",
      files: [SUM],
      estLines: 1,
      dependsOn: [],
      verify: "Look.",
      status: "pending" as const,
      attempts: [],
      boilerplate: false,
    },
    laterChunks: [],
    files: [{ path: SUM, content: WRONG, patch: `@@ -0,0 +1 @@\n+${WRONG}` }],
  };

  it("asks for each requirement on its own, and on a second look for what was sent back", async () => {
    const reply = {
      requirements: [{ requirement: "Adds.", trace: "sum(1, 2) returns -1.", isMet: false }],
      problems: [BUG],
    };
    const { provider, requests } = scriptedProvider([JSON.stringify(reply), JSON.stringify(reply)]);
    const context = { reviewer: provider, depth: "thorough" as const };

    const [issue] = await reviewChunkLogic(context, input);
    await reviewChunkLogic(context, { ...input, sentBack: [issue ?? ""] });

    expect(issue).toContain("It subtracts.");
    const [first, second] = requests;
    expect(first).toMatchObject({ effort: "low", maxThinkingTokens: 5_000 });
    expect(first?.system).toContain("Fill in `requirements` first.");
    expect(first?.system).toContain("with the input still going on or coming again");
    expect(first?.messages[0]?.content).not.toContain("second look");
    expect(second?.messages[0]?.content).toContain(`This is your second look. The chunk was changed after these were`);
    expect(second?.messages[0]?.content).toContain(`- ${issue}`);
  });

  it("runs the reviewer's test of a problem, drops one whose test passes, and sends the failing one along", async () => {
    const test = (name: string) => ({ path: `${name}.test.mjs`, content: `// ${name}\n` });
    const problems = ["passes", "fails", "broken"].map((name) => ({ ...BUG, problem: name, test: test(name) }));
    Object.assign(problems[1] ?? {}, { requirement: "Adds two numbers." });
    Object.assign(problems[2] ?? {}, { evidence: "x".repeat(700) });
    const withdrawn = { ...BUG, problem: "This is fine after all.", stillStands: false };
    const { provider } = scriptedProvider([JSON.stringify({ requirements: [], problems: [...problems, withdrawn] })]);
    const issues = await reviewChunkLogic(
      {
        reviewer: provider,
        depth: "thorough",
        runTest: async ({ path }) => ({
          result: path.split(".")[0] as "passes" | "fails" | "broken",
          output: "expected 3, got -1",
        }),
      },
      input,
    );
    expect(issues).toHaveLength(2);
    expect(issues[0]).toContain(
      "fails How it shows: sum(1, 2) gives -1. It breaks: “Adds two numbers.”\nThis test fails because of it:",
    );
    expect(issues[0]).toContain("expected 3, got -1");
    expect(issues[1]).toContain(`${"x".repeat(599)}… No test has shown this`);
  });
});
