import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const SUM_FUNCTION = "export function sum(a, b) {\n  return a + b;\n}\n";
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

/** An explanation that annotates line 1 of the first file the explainer is shown. */
function explanation(body: string): string {
  const file = /\\n([\w./-]+)(?:, a new file| after the chunk)\b/.exec(body)?.[1] ?? "unknown";
  return JSON.stringify({
    summary: `Adds ${file}.`,
    annotations: [{ file, range: { startLine: 1, endLine: 1 }, kind: "block", text: `Starts ${file}.` }],
    whyNotes: [],
    unitTests: [],
    next: body.includes("This is the last chunk.") ? null : { summary: "Builds on it.", connectsVia: "sum()" },
  });
}

/** Answers each LarkCode prompt by recognising its system prompt. */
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
  if (body.includes("You are the explainer")) return explanation(body);
  if (body.includes("The user tried this chunk and sent it back") || body.includes("The user sent this chunk back")) {
    return JSON.stringify({
      approach: "A function declaration.",
      title: "Add sum as a function",
      intent: "Declares sum with the function keyword.",
      files: [{ path: "src/sum.mjs", content: SUM_FUNCTION }],
    });
  }
  if (body.includes("The user changed direction in the chunk they just approved")) {
    return JSON.stringify({
      chunks: [
        {
          kind: "new",
          id: "002",
          replaces: ["002"],
          title: "Total the list",
          intent: "Adds total() on top of the sum function.",
          files: ["src/main.mjs", "test.mjs"],
          dependsOn: ["001"],
          verify: "node test.mjs",
          boilerplate: false,
          contents: [
            { path: "src/main.mjs", content: MAIN },
            { path: "test.mjs", content: TEST },
          ],
          reason: "Builds on the sum function.",
        },
      ],
      removed: [],
    });
  }
  if (body.includes("You are the chunker") && body.includes("sum negatives too")) {
    return JSON.stringify({ files: [{ path: "src/sum.mjs", content: SUM_FUNCTION }] });
  }
  if (body.includes("Write this chunk's code on top of the project as it is now")) {
    return JSON.stringify({
      files: [
        { path: "src/main.mjs", content: MAIN },
        { path: "test.mjs", content: TEST },
      ],
    });
  }
  throw new Error(`unexpected prompt: ${body.slice(0, 200)}`);
}

/** A project whose two-chunk plan is approved, with chunk 001 presented. */
async function presentedProject(): Promise<{ io: Io; out: string[]; err: string[]; store: HarnessStore }> {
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
    quiz: { mode: "off", passThreshold: 0.8 },
    models: { planner: model, chunker: model, explainer: model, reconciler: model },
  });
  await writeFile(join(cwd, "build.mjs"), BUILD);
  for (const args of [["spec", "sum numbers"], ["approve"], ["plan"], ["approve"]]) {
    expect(await run(args, io)).toBe(0);
  }
  out.length = 0;
  return { io, out, err, store };
}

describe("larkcode reject and replan", () => {
  it("rejects a chunk with a reason, shows an alternative, and re-plans the chunk that depends on it", async () => {
    const { io, out, err, store } = await presentedProject();

    expect(await run(["reject", "--reason", "too terse"], io)).toBe(0);
    expect(out.slice(0, 5)).toEqual([
      'Rejected "Chunk 001" and took it out of your files (src/sum.mjs).',
      'LarkCode will remember why ("too terse") and won\'t offer that approach again.',
      'Writing a different approach to "Chunk 001"...',
      "  Building...",
      "Explaining it...",
    ]);
    expect(out).toContain("Add sum as a function (1 of 2)");
    expect(out).toContain("(A different approach, since you rejected the last one.)");
    expect(await readFile(join(io.cwd, "src", "sum.mjs"), "utf8")).toBe(SUM_FUNCTION);
    out.length = 0;

    expect(await run(["approve"], io)).toBe(0);
    expect(out).toEqual([
      expect.stringMatching(/^Approved "Add sum as a function"\. Checkpoint [0-9a-f]{12}/),
      expect.stringMatching(/^Committed it to your branch as [0-9a-f]{7}\./),
      "You changed direction, so LarkCode is updating the rest of the LLD...",
      '  Building after "Total the list"...',
      "",
      'Re-plan after "Add sum as a function". What changed:',
      '  - Rejected "Adds src/sum.mjs." (too terse); went with: Add sum as a function. Declares sum with the function keyword.',
      "",
      'Affected chunks: "Chunk 002". Every other chunk stays as it was.',
      "  ~ Total the list: Builds on the sum function.",
      "",
      'New plan after "Add sum as a function":',
      "  - Total the list (4 lines: src/main.mjs, test.mjs)",
      "Drift: 1 modified, 0 added, 0 removed; 4 answer-key lines changed.",
      expect.stringMatching(/^Next: Look over the plan changes with "larkcode replan"/),
    ]);
    out.length = 0;

    expect(await run(["replan"], io)).toBe(0);
    expect(out).toContain("  ~ Total the list: Builds on the sum function.");
    out.length = 0;

    expect(await run(["approve"], io)).toBe(0);
    expect(out.slice(0, 3)).toEqual(["Updated the LLD.", 'Preparing "Total the list"...', "Explaining it..."]);
    expect(err).toEqual([]);
    expect((await store.readCursor()).phase).toBe("AWAIT_DECISION");
  });

  it("has a chunk fixed, and refuses without a problem", async () => {
    const { io, out, err, store } = await presentedProject();
    expect(await run(["fix"], io)).toBe(1);
    expect(err.join("\n")).toContain("Say what's wrong with the chunk");

    expect(await run(["fix", "--problem", "use a declaration"], io)).toBe(0);

    expect(out[0]).toBe('Sent "Chunk 001" back to be fixed. It stays in your files until the fix is ready.');
    expect(out).toContain("(Fixed as you asked.)");
    expect((await store.readPlan()).chunks[0]?.attempts[0]).toMatchObject({ kind: "fix", reason: "use a declaration" });
    expect((await store.readCursor()).phase).toBe("AWAIT_DECISION");
  });

  it("has a small change written in one chunk once the task is finished, and changes nothing before that", async () => {
    const { io, out, err, store } = await presentedProject();
    const planBefore = await store.readPlan();
    expect(await run(["change", "sum negatives too"], io)).toBe(1);
    expect(err.join("\n")).toContain("A small change starts once the current task is finished");
    expect(await store.readPlan()).toEqual(planBefore);
    expect(await run(["change"], io)).toBe(1);

    await store.writeCursor({ ...(await store.readCursor()), phase: "DONE", chunkId: null });
    err.length = 0;
    const code = await run(["change", "sum negatives too"], io);
    expect(err).toEqual([]);
    expect(code).toBe(0);

    expect(out).toContain("Doing it in one chunk: sum negatives too");
    const { chunks } = await store.readPlan();
    expect(chunks).toMatchObject([{ title: "sum negatives too", wholeRequest: true, status: "presented" }]);
  });

  it("asks why when no reason is given on a terminal", async () => {
    const { io, store } = await presentedProject();
    const asked: string[] = [];
    const ask = async (question: string) => {
      asked.push(question);
      return "wrong style";
    };

    expect(await run(["reject"], { ...io, ask })).toBe(0);

    expect(asked).toEqual([expect.stringMatching(/^Why are you rejecting this chunk\?/)]);
    expect((await store.readPlan()).chunks[0]?.attempts[0]?.reason).toBe("wrong style");
  });

  it("keeps the old plan when the re-plan is rejected, and goes on to the next chunk", async () => {
    const { io, out, store } = await presentedProject();
    await run(["reject", "--reason", "too terse"], io);
    await run(["approve"], io);
    out.length = 0;

    expect(await run(["reject"], io)).toBe(0);

    expect(out.slice(0, 2)).toEqual([
      "Kept the old LLD. Later chunks will be rewritten to fit your code as they come.",
      expect.stringMatching(/^Preparing "Chunk 002"\. The project has changed since the plan was made/),
    ]);
    expect((await store.readReplan()).status).toBe("declined");
  });

  it("explains what to do when there is nothing to re-plan", async () => {
    const { io, out, err } = await presentedProject();
    const before = out.length;
    expect(await run(["replan"], io)).toBe(1);
    expect(err).toEqual([expect.stringMatching(/^larkcode: Can't re-plan now: the session is at AWAIT_DECISION/)]);
    expect(out.slice(before)).toEqual([]);
  });
});
