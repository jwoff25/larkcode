import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { fakeModelServer, type RecordedRequest } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import type { Io } from "./io.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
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

/** An explanation that annotates line 1 of the first file the explainer is shown. */
function explanation(body: string): string {
  // body is JSON, so the newline before the path shows up as the two characters "\n".
  const file = /\\n([\w./-]+)(?:, a new file| after the chunk)\b/.exec(body)?.[1] ?? "unknown";
  return JSON.stringify({
    summary: `Adds ${file}.`,
    annotations: [{ file, range: { startLine: 1, endLine: 1 }, kind: "block", text: `Starts ${file}.` }],
    whyNotes: [{ decision: "No dependencies", alternative: "lodash", reason: "Too small to need one." }],
    unitTests: [],
    next: body.includes("This is the last chunk.") ? null : { summary: "Builds on it.", connectsVia: "sum()" },
  });
}

/**
 * A bug with a fix when the user made sum subtract; a question when they swapped its operands, until they answer it;
 * a style preference otherwise.
 */
function reconciliation(body: string): string {
  const base = { hunks: ["h1"], confidence: 0.9 };
  if (body.includes("b + a") && !body.includes("They answered in their own words")) {
    return JSON.stringify({
      items: [{ ...base, category: "ambiguous", summary: "Swaps the operands.", question: "Why swap them?" }],
    });
  }
  if (body.includes("a - b")) {
    return JSON.stringify({
      items: [
        {
          ...base,
          category: "bug",
          summary: "Makes sum subtract.",
          problem: "sum must add.",
          fix: { files: [{ path: "src/sum.mjs", content: SUM }] },
        },
      ],
    });
  }
  return JSON.stringify({
    items: [{ ...base, category: "style", summary: "Adds a comment.", convention: "Comment each module." }],
  });
}

/** Answers each LarkCode prompt by recognising its system prompt. */
function reply(request: RecordedRequest): string {
  const body = JSON.stringify(request.body);
  if (body.includes("list the clarifying questions"))
    return JSON.stringify({
      questions: [{ question: "Integers only?", suggestions: ["Integers only", "Decimals too"] }],
    });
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
  if (body.includes("You are the explainer")) return explanation(body);
  if (body.includes("You are the reconciler")) return reconciliation(body);
  if (body.includes("Write this chunk's code on top of the project as it is now")) {
    return JSON.stringify({
      files: [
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
  const cwd = await mkdtemp(join(tmpdir(), "larkcode-cli-"));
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
  await store.writeConfig({
    ...(await store.readConfig()),
    // These tests script the answer key and a plan cut from it.
    chunking: "answer-key",
    quiz: { mode: "off", passThreshold: 0.8 },
    models: { planner: model, chunker: model, explainer: model, reconciler: model },
  });
  await writeFile(join(cwd, "build.mjs"), BUILD);
  out.length = 0;
  return { io, out, err, requests: server.requests };
}

describe("spec, approve, plan and status", () => {
  it("takes a one-sentence request to an approved spec and an approved, build-checked plan", async () => {
    const { io, out, err, requests } = await project();
    const asked: string[] = [];
    const ask = async (q: string) => {
      asked.push(q);
      return "2";
    };

    expect(await run(["spec", "sum", "a", "list", "of", "numbers"], { ...io, ask })).toBe(0);
    expect(asked).toEqual([
      "Integers only?\n  1. Integers only\n  2. Decimals too\n" +
        "(Type 1-2 to pick, or type your own answer. Press Enter to let the planner decide.)",
    ]);
    // The choice number reaches the planner as the suggestion it picks.
    const specRequest = requests.find((r) => JSON.stringify(r.body).includes("Write the High Level Design"));
    expect(JSON.stringify(specRequest?.body)).toContain("Q: Integers only?\\nA: Decimals too");
    expect(out.splice(0)).toEqual([
      "Asking the planner about your request...",
      expect.stringMatching(/^Wrote the High Level Design \(~.*spec\.md\): Sum numbers$/),
      `Proposed checks: build \`${node} build.mjs\`, test \`${node} test.mjs\``,
      expect.stringMatching(/^Next: Read the High Level Design \(spec\.md in the folder/),
    ]);
    expect(await new HarnessStore(io.cwd).readText("request.md")).toBe("sum a list of numbers\n");

    expect(await run(["status"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "Phase: SPEC_REVIEW",
      expect.stringMatching(/^Next: Read the High Level Design \(spec\.md in the folder/),
      `LarkCode's files for this project: ${new HarnessStore(io.cwd).dir}`,
    ]);

    expect(await run(["approve"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      expect.stringMatching(/^Approved the HLD\. Checkpoint [0-9a-f]{12} at refs\/larkcode\/checkpoints\/spec$/),
      `"larkcode lld" will write a hidden answer key and run these commands on it in a temporary copy of the project: build \`${node} build.mjs\`, test \`${node} test.mjs\``,
      'Next: Run "larkcode lld".',
    ]);

    expect(await run(["plan"], io)).toBe(0);
    const planOutput = [
      "Plan: 2 chunks, 5 changed lines",
      "  1. Chunk 001 (1 lines: src/sum.mjs)",
      "       Intent 001.",
      "  2. Chunk 002 (4 lines: src/main.mjs, test.mjs)",
      "       Intent 002.",
      "The project builds after every chunk, applied in order.",
    ];
    expect(out.splice(0)).toEqual([
      "Writing the answer key (hidden)...",
      "Answer key ready: 3 files, build passed, tests passed.",
      "Planning the chunks...",
      '  Building after "Chunk 001"...',
      '  Building after "Chunk 002"...',
      ...planOutput,
      expect.stringMatching(/^Next: Look over the Low Level Design/),
    ]);

    expect(await run(["plan"], io)).toBe(0);
    expect(out.splice(0)).toEqual([...planOutput, expect.stringMatching(/^Next: Look over the Low Level Design/)]);

    const code = await run(["approve"], io);
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out.splice(0, 3)).toEqual(["Approved the LLD (2 chunks).", 'Preparing "Chunk 001"...', "Explaining it..."]);
    out.length = 0;

    expect(await run(["status"], io)).toBe(0);
    expect(out.splice(0, 2)).toEqual(["Phase: AWAIT_DECISION", 'Plan: 2 chunks, 0 approved, at "Chunk 001"']);
    expect(err).toEqual([]);
  });

  it("revises the spec from feedback without asking questions", async () => {
    const { io, out, requests } = await project();
    await run(["spec", "sum numbers"], io);
    out.length = 0;
    const before = requests.length;

    expect(await run(["spec", "--feedback", "handle an empty list"], io)).toBe(0);

    expect(out[0]).toBe("Revising the HLD...");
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

  it("prints no progress line before refusing a spec step at the wrong phase", async () => {
    const { io, out, err } = await project();

    expect(await run(["spec", "--feedback", "x"], io)).toBe(1);

    expect(out).toEqual([]);
    expect(err).toEqual([expect.stringMatching(/^larkcode: Can't revise the spec now: the session is at SPEC\./)]);
  });

  it("reports Ctrl-C as a cancellation with exit code 130, not as a crash", async () => {
    const { io, err } = await project();
    const controller = new AbortController();
    const ask = async () => {
      controller.abort();
      throw new DOMException("The operation was aborted", "AbortError");
    };

    expect(await run(["spec", "sum numbers"], { ...io, ask, signal: controller.signal })).toBe(130);
    expect(err).toEqual(["larkcode: cancelled"]);
  });

  it("explains the phase instead of crashing when plan runs before a session has started", async () => {
    const { io, err } = await project();
    const store = new HarnessStore(io.cwd);
    await store.writeCursor({ ...(await store.readCursor()), phase: "INIT" });

    expect(await run(["plan"], io)).toBe(1);
    expect(err).toEqual([expect.stringMatching(/^larkcode: Can't write a plan now: the session is at INIT\./)]);
  });

  it("explains a project that is not set up and a missing model", async () => {
    const { io, err } = await project();
    const empty = await mkdtemp(join(tmpdir(), "larkcode-cli-"));
    dirs.push(empty);
    expect(await run(["status"], { ...io, cwd: empty })).toBe(1);
    expect(err.pop()).toMatch(/^larkcode: LarkCode isn't set up in .*\. Run "larkcode init" there first\.$/);

    const store = new HarnessStore(io.cwd);
    await store.writeConfig({ ...(await store.readConfig()), models: {} });
    expect(await run(["spec", "sum numbers"], io)).toBe(1);
    expect(err.pop()).toMatch(/^larkcode: No model is set for the planner role\./);
  });
});

describe("next, approve and back: the approval loop", () => {
  /** A project whose plan (two chunks) has just been approved, so chunk 001 is presented. */
  async function presentingProject() {
    const result = await project();
    const { io, out } = result;
    for (const argv of [["spec", "sum numbers"], ["approve"], ["plan"], ["approve"]])
      expect(await run(argv, io)).toBe(0);
    out.length = 0;
    return result;
  }

  const readProjectFile = (cwd: string, path: string) => readFile(join(cwd, ...path.split("/")), "utf8");

  it("prints what approving is doing, step by step, on a terminal", async () => {
    const { io, out } = await presentingProject();
    expect(await run(["next"], io)).toBe(0);
    out.length = 0;

    expect(await run(["approve"], { ...io, stdoutIsTTY: true })).toBe(0);

    const activity = out.filter((line) => line.startsWith("  · "));
    expect(activity).toEqual(
      expect.arrayContaining([
        "  · Saving a checkpoint of the project...",
        expect.stringMatching(/^ {2}· Saving a checkpoint of the project: done in \d+s$/),
        "  · Looking for your edits to the chunk...",
        "  · Committing the chunk to your branch...",
        expect.stringMatching(/^ {2}· Committing the chunk to your branch: done in \d+s$/),
        expect.stringMatching(/^ {2}· Waiting for the explainer \(.+\)\.\.\.$/),
        expect.stringMatching(/^ {2}· Explainer \(.+\) answered in \d+s$/),
      ]),
    );
    // Notes print as plain lines, and the step's own lines still say what happened.
    const plain = out.filter((line) => !line.startsWith("  · "));
    expect(plain[0]).toBe("You didn't change the chunk's code, so I'm approving it as it is.");
    expect(plain.find((line) => line.startsWith("Approved"))).toMatch(/^Approved "Chunk 001"\./);
  });

  it("keeps piped output to the step's own lines", async () => {
    const { io, out } = await presentingProject();
    expect(await run(["next"], io)).toBe(0);
    out.length = 0;

    expect(await run(["approve"], { ...io, stdoutIsTTY: false })).toBe(0);

    expect(out.filter((line) => line.startsWith("  · "))).toEqual([]);
  });

  it("builds the whole feature by approving every chunk", async () => {
    const { io, out, err } = await presentingProject();

    expect(await run(["next"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "",
      "Chunk 001 (1 of 2)",
      "",
      "Adds src/sum.mjs.",
      "",
      expect.stringMatching(
        /^diff --git a\/src\/sum\.mjs b\/src\/sum\.mjs\n(.*\n)*\+export const sum = \(a, b\) => a \+ b;$/,
      ),
      "",
      "Notes:",
      "  src/sum.mjs:1 [block] Starts src/sum.mjs.",
      "",
      "Why:",
      "  - No dependencies, not lodash: Too small to need one.",
      "",
      "Verify: node test.mjs",
      "After this: Chunk 002. Builds on it. (connects via sum())",
      expect.stringMatching(/^Next: Review the chunk/),
    ]);
    expect(await readProjectFile(io.cwd, "src/sum.mjs")).toBe(SUM);

    expect(await run(["approve"], io)).toBe(0);
    expect(out[0]).toMatch(
      /^Approved "Chunk 001"\. Checkpoint [0-9a-f]{12} at refs\/larkcode\/checkpoints\/chunk-001$/,
    );
    expect(out).toContain("Chunk 002 (2 of 2)");
    expect(out).toContain("This is the last chunk.");
    out.length = 0;

    expect(await run(["approve"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      expect.stringMatching(/^Approved "Chunk 002"\./),
      expect.stringMatching(/^Committed it to your branch as [0-9a-f]{7}\. Undo it any time with "larkcode revert"\.$/),
      "That was the last chunk: the whole plan is built.",
      expect.stringMatching(/^Next: Every chunk is approved\./),
    ]);
    expect(await readProjectFile(io.cwd, "src/main.mjs")).toBe(MAIN);
    expect(await readProjectFile(io.cwd, "test.mjs")).toBe(TEST);

    expect(await run(["status"], io)).toBe(0);
    expect(out.splice(0, 2)).toEqual(["Phase: DONE", "Plan: 2 chunks, 2 approved"]);
    expect(await run(["plan"], io)).toBe(0);
    expect(out).toContain("  1. Chunk 001 [approved] (1 lines: src/sum.mjs)");
    out.length = 0;

    // Each chunk is a commit, which can be undone file by file.
    expect(await run(["history"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "2 chunk commits on this branch, newest first:",
      expect.stringMatching(/^ {2}[0-9a-f]{7} {2}Chunk 002 {2}\(\d{4}-\d\d-\d\d \d\d:\d\d\)$/),
      "           A src/main.mjs",
      "           A test.mjs",
      expect.stringMatching(/^ {2}[0-9a-f]{7} {2}Chunk 001 /),
      "           A src/sum.mjs",
      'Undo one with "larkcode revert <commit>", or only some files with "larkcode revert <commit> <file>...".',
    ]);
    const second = git(io.cwd, "rev-parse", "--short=7", "HEAD");
    expect(await run(["revert", second, "./test.mjs"], io)).toBe(0);
    expect(out.splice(0)).toEqual([expect.stringMatching(/^Reverted test\.mjs with a new commit [0-9a-f]{7}\.$/)]);
    await expect(readProjectFile(io.cwd, "test.mjs")).rejects.toThrow(/ENOENT/);
    expect(await readProjectFile(io.cwd, "src/main.mjs")).toBe(MAIN);
    expect(await run(["history"], io)).toBe(0);
    expect(out).toContain("           A test.mjs  (reverted)");
    expect(err).toEqual([]);
  });

  it("goes back to an earlier chunk, and starts over from the plan or the spec", async () => {
    const { io, out, err } = await presentingProject();
    expect(await run(["approve"], io)).toBe(0);
    out.length = 0;

    expect(await run(["back", "--to", "1"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "Took 1 later chunk out of your files, and kept it for when you come forward again.",
      "Everything as it was is saved in the checkpoint refs/larkcode/checkpoints/before-restart.",
      '"Chunk 001" is the chunk on show again. You approved it, so it stays approved.',
      expect.stringMatching(/^Next: "larkcode approve" moves on/),
    ]);

    expect(await run(["restart", "plan"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      "Took 1 chunk out of your files.",
      "Everything as it was is saved in the checkpoint refs/larkcode/checkpoints/before-restart.",
      expect.stringMatching(/^Next: Look over the Low Level Design/),
    ]);
    await expect(readProjectFile(io.cwd, "src/sum.mjs")).rejects.toThrow(/ENOENT/);

    expect(await run(["restart", "spec"], io)).toBe(0);
    expect(out.at(-1)).toMatch(/^Next: Read the High Level Design \(spec\.md in the folder/);
    expect(await run(["restart", "nowhere"], io)).toBe(1);
    expect(err.pop()).toMatch(/Say where to start over from/);
  });

  it("goes back a chunk, refusing to lose the user's edits unless asked", async () => {
    const { io, out, err } = await presentingProject();
    expect(await run(["approve"], io)).toBe(0);
    await writeFile(join(io.cwd, "test.mjs"), "// my test\n");
    out.length = 0;

    expect(await run(["back"], io)).toBe(1);
    expect(err.pop()).toMatch(/^larkcode: You've changed test\.mjs since this chunk was presented/);

    expect(await run(["back", "--discard-edits"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      'Took "Chunk 002" out of your files (src/main.mjs, test.mjs).',
      '"Chunk 001" is the chunk on show again. You approved it, so it stays approved.',
      expect.stringMatching(/^Next: "larkcode approve" moves on/),
    ]);
    await expect(readProjectFile(io.cwd, "test.mjs")).rejects.toThrow(/ENOENT/);

    expect(await run(["back"], io)).toBe(0);
    expect(out.splice(0)).toEqual([
      'Took "Chunk 001" out of your files (src/sum.mjs).',
      "Back at the LLD, before the first chunk.",
      expect.stringMatching(/^Next: Look over the Low Level Design/),
    ]);
  });

  it("keeps the approval when showing the next chunk fails, and says how to retry", async () => {
    const { io, out, err } = await presentingProject();
    const store = new HarnessStore(io.cwd);
    const config = await store.readConfig();
    await store.writeConfig({ ...config, models: { planner: config.models.planner, chunker: config.models.chunker } });

    expect(await run(["approve"], io)).toBe(1);
    expect(out[0]).toMatch(/^Approved "Chunk 001"\./);
    expect(err).toEqual([
      expect.stringMatching(/^larkcode: No model is set for the explainer role\./),
      'Your approval is saved. Run "larkcode next" to try again.',
    ]);
    expect((await store.readCursor()).phase).toBe("GENERATE_CHUNK");
  });

  it("reviews the user's edits on approval: flags a bug, applies the fix once accepted, then approves", async () => {
    const { io, out, err } = await presentingProject();
    await writeFile(join(io.cwd, "src", "sum.mjs"), "export const sum = (a, b) => a - b;\n");

    expect(await run(["approve"], io)).toBe(0);
    expect(out).toContain("You edited the chunk. Reviewing your edits (1 change)...");
    expect(out).toContain("1. Makes sum subtract. (src/sum.mjs)");
    expect(out).toContain("   Possible bug: sum must add.");
    expect(out).toContain("   larkcode review accept 1   or   larkcode review reject 1 (keep your code)");
    expect(out.at(-1)).toMatch(/^Next: LarkCode has reviewed your edits/);
    out.length = 0;

    expect(await run(["approve"], io)).toBe(1);
    expect(err.pop()).toMatch(/still needs you:\n {2}1\. Makes sum subtract\. \(accept or reject\)/);
    expect(await run(["review"], io)).toBe(0);
    expect(out).toContain("1 item needs you before the chunk can be approved.");
    out.length = 0;

    expect(await run(["review", "accept", "1"], io)).toBe(0);
    expect(out[0]).toBe("Applied item 1 to your files.");
    expect(out).toContain("   You accepted the fix.");
    expect(await readProjectFile(io.cwd, "src/sum.mjs")).toBe(SUM);
    out.length = 0;

    expect(await run(["approve"], io)).toBe(0);
    expect(out).toContainEqual(expect.stringMatching(/^Approved "Chunk 001"\./));
    expect(out).toContain("Chunk 002 (2 of 2)");
    expect(err).toEqual([]);
  });

  it("answers a review question in the user's own words", async () => {
    const { io, out, err } = await presentingProject();
    await writeFile(join(io.cwd, "src", "sum.mjs"), "export const sum = (a, b) => b + a;\n");
    expect(await run(["approve"], io)).toBe(0);
    expect(out).toContain("1. Swaps the operands. (src/sum.mjs)");
    out.length = 0;

    expect(await run(["review", "answer", "1", "I", "like", "b", "first"], io)).toBe(0);

    expect(out[0]).toBe("Recorded your answer for item 1.");
    expect(out).toContain(
      "   Style preference. Added to the project's conventions.md on approval: Comment each module.",
    );
    expect(err).toEqual([]);
  });

  it("records a style edit in the conventions and approves without asking", async () => {
    const { io, out, err } = await presentingProject();
    await writeFile(join(io.cwd, "src", "sum.mjs"), `// Adds.\n${SUM}`);

    expect(await run(["approve"], io)).toBe(0);

    expect(out).toContain("(Rewritten to fit your changes to the project.)");
    expect(out).toContain(
      "   Style preference. Added to the project's conventions.md on approval: Comment each module.",
    );
    expect(out).toContain("Your own changes are kept in the checkpoint, and later chunks build on them.");
    // Already approved, so it doesn't tell the user to approve.
    expect(out).toContain("Nothing in the review needs you.");
    expect(out.join("\n")).not.toContain("to approve the chunk");
    expect(await new HarnessStore(io.cwd).readText("conventions.md")).toContain("- Comment each module.");
    expect(err).toEqual([]);
  });

  it.each([
    [["review"], /There is no review open: the session is at SPEC\./],
    [["review", "accept"], /review takes no arguments/],
    [["review", "answer", "1"], /review takes no arguments/],
    [["review", "accept", "1"], /Can't decide on a review item now: the session is at SPEC\./],
  ])("rejects %j with one clean message", async (argv, message) => {
    const { io, err } = await project();
    expect(await run(argv, io)).toBe(1);
    expect(err).toEqual([expect.stringMatching(message)]);
  });

  it.each([
    [["next"], /Can't show the next chunk now: the session is at SPEC\./],
    [["back"], /Can't go back now: the session is at SPEC\./],
    [["back", "a", "b"], /back takes at most one path/],
  ])("rejects %j with one clean message", async (argv, message) => {
    const { io, err } = await project();
    expect(await run(argv, io)).toBe(1);
    expect(err).toEqual([expect.stringMatching(message)]);
  });
});
