import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@stepwise/core";
import { fakeModelServer, type RecordedRequest } from "@stepwise/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const node = process.execPath;
const SUM = "export const sum = (a, b) => a + b;\n";
const MAIN = 'import { sum } from "./sum.mjs";\nexport const total = (xs) => xs.reduce(sum, 0);\n';
const TEST = 'import { total } from "./src/main.mjs";\nif (total([1, 2]) !== 3) process.exit(1);\n';
const BUILD = `import { existsSync, readdirSync } from "node:fs";
if (existsSync("src")) for (const f of readdirSync("src")) await import(\`./src/\${f}\`);
`;

const chunk = (id: string, files: string[], dependsOn: string[] = []) => ({
  id,
  title: `Chunk ${id}`,
  intent: `Intent ${id}.`,
  files,
  dependsOn,
  verify: "node test.mjs",
  boilerplate: false,
  intermediate: [],
});

/** Answers each LarkCode prompt by recognising its system prompt. */
function reply(request: RecordedRequest): string {
  const body = JSON.stringify(request.body);
  if (body.includes("list the clarifying questions")) return JSON.stringify({ questions: ["Integers only?"] });
  if (body.includes("Write the design spec")) {
    return JSON.stringify({
      title: "Sum numbers",
      goal: "Add up a list.",
      design: "src/sum.mjs and src/main.mjs.",
      assumptions: [],
      outOfScope: [],
      decisions: [],
      checks: { build: [node, "build.mjs"], test: [node, "test.mjs"] },
    });
  }
  if (body.includes("Write the complete reference implementation")) {
    return JSON.stringify({
      files: [
        { path: "src/sum.mjs", content: SUM },
        { path: "src/main.mjs", content: MAIN },
        { path: "test.mjs", content: TEST },
      ],
    });
  }
  if (body.includes("Split the answer key into an ordered plan")) {
    return JSON.stringify({
      chunks: [chunk("001", ["src/sum.mjs"]), chunk("002", ["src/main.mjs", "test.mjs"], ["001"])],
    });
  }
  throw new Error(`unexpected prompt: ${body.slice(0, 200)}`);
}

async function project(): Promise<{ io: Io; out: string[]; err: string[]; requests: RecordedRequest[] }> {
  const cwd = await mkdtemp(join(tmpdir(), "stepwise-cli-"));
  dirs.push(cwd);
  const out: string[] = [];
  const err: string[] = [];
  const server = fakeModelServer(reply);
  const io: Io = {
    cwd,
    env: { PATH: process.env.PATH },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    fetch: server.fetch,
  };
  expect(await run(["init"], io)).toBe(0);
  const store = new HarnessStore(cwd);
  const model = { provider: "openai-compatible" as const, model: "fake", baseUrl: "http://localhost:1/v1" };
  await store.writeConfig({ ...(await store.readConfig()), models: { planner: model, chunker: model } });
  await writeFile(join(cwd, "build.mjs"), BUILD);
  out.length = 0;
  return { io, out, err, requests: server.requests };
}

describe("spec, approve, plan and status", () => {
  it("takes a one-sentence request to an approved spec and an approved, build-checked plan", async () => {
    const { io, out, err } = await project();
    const asked: string[] = [];
    const ask = async (q: string) => {
      asked.push(q);
      return "Yes";
    };

    expect(await run(["spec", "sum", "a", "list", "of", "numbers"], { ...io, ask })).toBe(0);
    expect(asked).toEqual(["Integers only?"]);
    expect(out.splice(0)).toEqual([
      "Asking the planner about your request...",
      "Wrote .harness/spec.md: Sum numbers",
      `Proposed checks: build \`${node} build.mjs\`, test \`${node} test.mjs\``,
      expect.stringMatching(/^Next: Read \.harness\/spec\.md/),
    ]);
    expect(await new HarnessStore(io.cwd).readText("request.md")).toBe("sum a list of numbers\n");

    expect(await run(["status"], io)).toBe(0);
    expect(out.splice(0)).toEqual(["Phase: SPEC_REVIEW", expect.stringMatching(/^Next: Read \.harness\/spec\.md/)]);

    expect(await run(["approve"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      expect.stringMatching(/^Approved the spec\. Checkpoint [0-9a-f]{12} at refs\/stepwise\/checkpoints\/spec$/),
      `"stepwise plan" will write a hidden answer key and run these commands on it in a temporary copy of the project: build \`${node} build.mjs\`, test \`${node} test.mjs\``,
      'Next: Run "stepwise plan".',
    ]);

    expect(await run(["plan"], io)).toBe(0);
    const planOutput = [
      "Plan: 2 chunks, 5 changed lines",
      "  001  Chunk 001 (1 lines: src/sum.mjs)",
      "       Intent 001.",
      "  002  Chunk 002 (4 lines: src/main.mjs, test.mjs)",
      "       Intent 002.",
      "The project builds after every chunk, applied in order.",
    ];
    expect(out.splice(0)).toEqual([
      "Writing the answer key (hidden)...",
      "Answer key ready: 3 files, build passed, tests passed.",
      "Planning the chunks...",
      "  Building after chunk 001 of 2...",
      "  Building after chunk 002 of 2...",
      ...planOutput,
      expect.stringMatching(/^Next: Look over the plan/),
    ]);

    expect(await run(["plan"], io)).toBe(0);
    expect(out.splice(0)).toEqual([...planOutput, expect.stringMatching(/^Next: Look over the plan/)]);

    expect(await run(["approve"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "Approved the plan (2 chunks). First up: 001 Chunk 001",
      expect.stringMatching(/^Next: The plan is approved\./),
    ]);

    expect(await run(["status"], io)).toBe(0);
    expect(out.splice(0, 2)).toEqual(["Phase: GENERATE_CHUNK", "Plan: 2 chunks, at chunk 001"]);
    expect(err).toEqual([]);
  });

  it("revises the spec from feedback without asking questions", async () => {
    const { io, out, requests } = await project();
    await run(["spec", "sum numbers"], io);
    out.length = 0;
    const before = requests.length;

    expect(await run(["spec", "--feedback", "handle an empty list"], io)).toBe(0);

    expect(out[0]).toBe("Revising the spec...");
    expect(requests).toHaveLength(before + 1);
    expect(JSON.stringify(requests.at(-1)?.body)).toContain("handle an empty list");
  });

  it.each([
    [["spec"], /spec needs a request/],
    [["spec", "x", "--feedback", "y"], /spec takes either a request or --feedback, not both/],
    [["plan"], /Can't write a plan now: the session is at SPEC\./],
    [["approve"], /Can't approve anything now: the session is at SPEC\./],
    [["status", "a", "b"], /status takes at most one path/],
  ])("rejects %j with one clean message", async (argv, message) => {
    const { io, err } = await project();
    expect(await run(argv, io)).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(message);
  });

  it("reports Ctrl-C as a cancellation with exit code 130, not as a crash", async () => {
    const { io, err } = await project();
    const controller = new AbortController();
    const ask = async () => {
      controller.abort();
      throw new DOMException("The operation was aborted", "AbortError");
    };

    expect(await run(["spec", "sum numbers"], { ...io, ask, signal: controller.signal })).toBe(130);
    expect(err).toEqual(["stepwise: cancelled"]);
  });

  it("explains the phase instead of crashing when plan runs before a session has started", async () => {
    const { io, err } = await project();
    const store = new HarnessStore(io.cwd);
    await store.writeCursor({ ...(await store.readCursor()), phase: "INIT" });

    expect(await run(["plan"], io)).toBe(1);
    expect(err).toEqual([expect.stringMatching(/^stepwise: Can't write a plan now: the session is at INIT\./)]);
  });

  it("explains a missing .harness/ and a missing model", async () => {
    const { io, err } = await project();
    const empty = await mkdtemp(join(tmpdir(), "stepwise-cli-"));
    dirs.push(empty);
    expect(await run(["status"], { ...io, cwd: empty })).toBe(1);
    expect(err.pop()).toMatch(/^stepwise: No \.harness\/ in .*\. Run "stepwise init" first\.$/);

    const store = new HarnessStore(io.cwd);
    await store.writeConfig({ ...(await store.readConfig()), models: {} });
    expect(await run(["spec", "sum numbers"], io)).toBe(1);
    expect(err.pop()).toMatch(/^stepwise: No model is set for the planner role\./);
  });
});
