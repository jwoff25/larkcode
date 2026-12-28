import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { fakeModelServer, type RecordedRequest } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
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

/** A one-question round: the first asks about sum (with a snippet), the retry (after a failure) about its export. */
function quizRound(body: string): string {
  const isRetry = body.includes("They missed");
  return JSON.stringify({
    reexplanation: isRetry ? "sum is a function value bound to a name." : null,
    questions: [
      {
        kind: "multiple-choice",
        prompt: isRetry ? "How is sum made available to other files?" : "What does sum(2, 3) return?",
        concept: isRetry ? "exports" : "arrow functions",
        code: isRetry ? null : "sum(2, 3);",
        choices: (isRetry ? ["export", "global"] : ["5", "23"]).map((text) => ({ text, why: `Why ${text}.` })),
        correct: 0,
        explanation: isRetry ? "It is exported." : "It adds.",
      },
    ],
  });
}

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
  if (body.includes("You are the quizmaster")) return quizRound(body);
  throw new Error(`unexpected prompt: ${body.slice(0, 200)}`);
}

/** A learn-mode project (quizzes gated) with chunk 001 presented and waiting at QUIZ. */
async function quizProject(): Promise<{ io: Io; out: string[]; err: string[] }> {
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
  expect(await run(["init"], io)).toBe(0);
  const store = new HarnessStore(cwd);
  const model = { provider: "openai-compatible" as const, model: "fake", baseUrl: "http://localhost:1/v1" };
  await store.writeConfig({
    ...(await store.readConfig()),
    // These tests script the answer key and a plan cut from it.
    chunking: "answer-key",
    models: { planner: model, chunker: model, explainer: model, quizmaster: model },
  });
  await writeFile(join(cwd, "build.mjs"), BUILD);
  for (const step of [["spec", "sum numbers"], ["approve"], ["plan"], ["approve"]]) {
    expect(await run(step, io)).toBe(0);
  }
  expect(err).toEqual([]);
  expect(out.at(-1)).toMatch(/^Next: The chunk is in your files\. Take its quiz with "larkcode quiz"/);
  out.length = 0;
  // Leave the choices in the order the quizmaster wrote them.
  vi.spyOn(Math, "random").mockReturnValue(0.999_999);
  return { io, out, err };
}

describe("larkcode quiz", () => {
  it("gates the chunk on its quiz: a failed round, new questions with a re-explanation, then a pass", async () => {
    const { io, out, err } = await quizProject();

    expect(await run(["approve"], io)).toBe(1);
    expect(err.pop()).toMatch(/^larkcode: Chunk 001 has a quiz to pass before you can approve it: run "larkcode quiz"/);
    expect(await run(["quiz", "skip"], io)).toBe(1);
    err.length = 0;

    expect(await run(["quiz"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "Writing the quiz...",
      "",
      'Quiz on "Chunk 001":',
      "",
      "1. What does sum(2, 3) return?",
      "   1 | sum(2, 3);",
      "   A) 5",
      "   B) 23",
      "",
      "Answer with: larkcode quiz answer <1>",
    ]);

    expect(await run(["quiz", "answer", "b"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "",
      "Score: 0%",
      "",
      "1. Not quite: What does sum(2, 3) return?",
      "   Your answer: B) 23",
      "   Why 23. The answer is A. It adds.",
      "",
      'Not passed yet: 0%, and 80% passes. Run "larkcode quiz" for new questions, with what you missed explained another way.',
    ]);

    const asked: string[] = [];
    const ask = async (question: string) => {
      asked.push(question);
      return "A";
    };
    expect(await run(["quiz"], { ...io, ask })).toBe(0);
    expect(asked).toEqual(["Answer 1 (A-B): "]);
    expect(out.splice(0)).toEqual([
      "Writing new questions...",
      "",
      "What you missed, explained another way:",
      "sum is a function value bound to a name.",
      "",
      'Quiz on "Chunk 001" (round 2):',
      "",
      "1. How is sum made available to other files?",
      "   A) export",
      "   B) global",
      "",
      "Score: 100%",
      "",
      "1. Right: How is sum made available to other files?",
      "   Your answer: A) export",
      "   It is exported.",
      "",
      'You passed the quiz on "Chunk 001".',
      expect.stringMatching(/^Next: Review the chunk/),
    ]);

    expect(await run(["approve"], io)).toBe(0);
    expect(out.at(-1)).toMatch(/^Next: The chunk is in your files\. Take its quiz/);
    expect(err).toEqual([]);
  });

  it("explains the chunk again on request, aimed at what was unclear", async () => {
    const { io, out } = await quizProject();

    expect(await run(["reexplain", "--focus", "the arrow"], io)).toBe(0);

    expect(out.slice(0, 3)).toEqual([
      "Explaining the chunk again, another way...",
      "",
      "Another way to see src/sum.mjs.",
    ]);
    expect(out.at(-1)).toMatch(/^Next: The chunk is in your files\. Take its quiz/);
  });

  it("refuses bad usage", async () => {
    const { io, err } = await quizProject();
    expect(await run(["quiz", "answer"], io)).toBe(1);
    expect(await run(["quiz", "nope"], io)).toBe(1);
    expect(err).toEqual([
      expect.stringMatching(/^larkcode: quiz takes/),
      expect.stringMatching(/^larkcode: quiz takes/),
    ]);
  });
});
