import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { fakeModelServer, type RecordedRequest } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

const node = process.execPath;
const SUM = "export const sum = (a, b) => a + b;\n";
const MAIN = 'import { sum } from "./sum.mjs";\nexport const total = (xs) => xs.reduce(sum, 0);\n';
const BUILD = `import { existsSync, readdirSync } from "node:fs";
if (existsSync("src")) for (const f of readdirSync("src")) await import(\`./src/\${f}\`);
`;

const planned = (id: string, files: string[], dependsOn: string[] = []) => ({
  id,
  title: `Chunk ${id}`,
  intent: `Intent ${id}.`,
  files,
  dependsOn,
  verify: "node build.mjs",
  boilerplate: false,
  intermediate: [],
});

function reply(request: RecordedRequest): string {
  const body = JSON.stringify(request.body);
  if (body.includes("Write the High Level Design")) {
    return JSON.stringify({
      title: "Sum numbers",
      description: "Add up a list.",
      background: "Needed for a demo.",
      techStack: [],
      userRequirements: ["A user can run it."],
      functionalRequirements: ["It works."],
      diagrams: [
        { kind: "architecture", title: "Parts", caption: "The parts.", mermaid: "flowchart LR\n  main --> sum" },
      ],
      risks: [],
      assumptions: [],
      outOfScope: [],
      decisions: [],
      checks: { build: [node, "build.mjs"] },
    });
  }
  if (body.includes("Write the complete reference implementation")) {
    return JSON.stringify({
      files: [
        { path: "src/sum.mjs", content: SUM },
        { path: "src/main.mjs", content: MAIN },
      ],
    });
  }
  if (body.includes("Split the answer key into an ordered plan")) {
    return JSON.stringify({ chunks: [planned("001", ["src/sum.mjs"]), planned("002", ["src/main.mjs"], ["001"])] });
  }
  if (body.includes("Suggest manual tests")) {
    return JSON.stringify({
      note: null,
      prerequisites: ["Open a terminal in the project folder"],
      tests: [
        { title: "Adds two numbers", steps: ["Run node sum.mjs 2 3"], expected: "5" },
        { title: "Adds negatives", steps: ["Run node sum.mjs -1 -2"], expected: "-3" },
      ],
      testData: [{ path: "numbers.txt", content: "1\n2\n" }],
    });
  }
  if (body.includes("You are the explainer")) {
    const file = /\\n([\w./-]+)(?:, a new file| after the chunk)\b/.exec(body)?.[1] ?? "unknown";
    const isAgain = body.includes("explained again, differently");
    return JSON.stringify({
      summary: isAgain ? `Another way to see ${file}.` : `Adds ${file}.`,
      annotations: [{ file, range: { startLine: 1, endLine: 1 }, kind: "block", text: `Starts ${file}.` }],
      whyNotes: [],
      unitTests: [],
      next: body.includes("This is the last chunk.") ? null : { summary: "Builds on it.", connectsVia: "sum()" },
    });
  }
  throw new Error(`unexpected prompt: ${body.slice(0, 200)}`);
}

/** A pro-mode project (no quiz) with gated manual tests and chunk 001 presented, waiting at VERIFY. */
async function verifyProject(): Promise<{ io: Io; out: string[]; err: string[] }> {
  const cwd = await mkdtemp(join(tmpdir(), "larkcode-cli-"));
  dirs.push(cwd);
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    cwd,
    env: { PATH: process.env.PATH },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    fetch: fakeModelServer(reply).fetch,
  };
  expect(await run(["init", "--mode", "pro"], io)).toBe(0);
  const store = new HarnessStore(cwd);
  const model = { provider: "openai-compatible" as const, model: "fake", baseUrl: "http://localhost:1/v1" };
  await store.writeConfig({
    ...(await store.readConfig()),
    // These tests script the answer key and a plan cut from it.
    chunking: "answer-key",
    manualTests: { mode: "gated" },
    models: { planner: model, chunker: model, explainer: model },
  });
  await writeFile(join(cwd, "build.mjs"), BUILD);
  for (const step of [["spec", "sum numbers"], ["approve"], ["plan"], ["approve"]]) {
    expect(await run(step, io)).toBe(0);
  }
  expect(err).toEqual([]);
  expect(out.at(-1)).toMatch(/^Next: The chunk is in your files\. Get manual tests for it with "larkcode verify"/);
  out.length = 0;
  return { io, out, err };
}

/** The checklist `larkcode verify` prints for the project at `root`. */
const checklist = (root: string) => [
  "",
  'Manual tests for "Chunk 001":',
  "",
  "Prerequisites (do these once, before the tests):",
  "  1. Open a terminal in the project folder",
  "  LarkCode made these files for the tests and deletes them when you're done with the tests:",
  `    ${new HarnessStore(root).path("test-data/numbers.txt")}`,
  "",
  "Test cases:",
  "",
  "[ ] 1. Adds two numbers",
  "      1) Run node sum.mjs 2 3",
  "      Expect: 5",
  "",
  "[ ] 2. Adds negatives",
  "      1) Run node sum.mjs -1 -2",
  "      Expect: -3",
];

describe("larkcode verify", () => {
  it("gates the chunk on its manual tests until every one is checked off", async () => {
    const { io, out, err } = await verifyProject();

    expect(await run(["approve"], io)).toBe(1);
    expect(err.pop()).toMatch(/^larkcode: "Chunk 001" has manual tests to check off before you can approve it/);
    expect(await run(["verify", "skip"], io)).toBe(1);
    err.length = 0;

    expect(await run(["verify"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "Writing manual tests for the chunk...",
      ...checklist(io.cwd),
      expect.stringMatching(/^Still to check off: 1, 2\. When a test works, run "larkcode verify check <n>\.\.\."/),
    ]);

    expect(await run(["verify", "check", "2"], io)).toBe(0);
    expect(out).toContain("[x] 2. Adds negatives");
    expect(out.at(-1)).toMatch(/^Still to check off: 1\./);
    expect(await run(["approve"], io)).toBe(1);
    expect(err.pop()).toMatch(/still to do: 1/);
    out.length = 0;

    // On a terminal it asks about each test still open.
    const asked: string[] = [];
    const ask = async (question: string) => {
      asked.push(question);
      return "y";
    };
    expect(await run(["verify"], { ...io, ask })).toBe(0);
    expect(asked).toEqual(["Did test 1 (Adds two numbers) work? [y/N] "]);
    expect(out.at(-1)).toBe('Every manual test is checked off. Next: run "larkcode approve".');

    expect(await run(["approve"], io)).toBe(0);
    expect(out.at(-1)).toMatch(/^Next: The chunk is in your files\. Get manual tests/);
    expect(err).toEqual([]);
  });

  it("puts a test back on the list with uncheck", async () => {
    const { io, out } = await verifyProject();
    expect(await run(["verify"], io)).toBe(0);
    expect(await run(["verify", "check", "1,2"], io)).toBe(0);
    expect(await run(["verify", "uncheck", "1"], io)).toBe(0);
    expect(out).toContain("[ ] 1. Adds two numbers");
    expect(out.at(-1)).toMatch(/^Still to check off: 1\./);
  });

  it("refuses bad usage", async () => {
    const { io, err } = await verifyProject();
    expect(await run(["verify", "check"], io)).toBe(1);
    expect(await run(["verify", "check", "one"], io)).toBe(1);
    expect(await run(["verify", "nope"], io)).toBe(1);
    expect(err).toEqual([
      expect.stringMatching(/^larkcode: verify takes/),
      expect.stringMatching(/^larkcode: "one" isn't a test number/),
      expect.stringMatching(/^larkcode: verify takes/),
    ]);
  });
});
