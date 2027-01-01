import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_NOTES, HarnessStore, projectStateDir } from "@larkcode/core";
import { fakeModelServer, type RecordedRequest } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import { applyEdits } from "./hook-commands.js";
import type { Io } from "./io.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

const SUM = "export const sum = (a, b) => a + b;\n";
const MAIN = 'import { sum } from "./sum.mjs";\nexport const total = (xs) => xs.reduce(sum, 0);\n';

const planned = (id: string, files: string[], dependsOn: string[] = []) => ({
  id,
  title: `Chunk ${id}`,
  intent: `Intent ${id}.`,
  files,
  dependsOn,
  verify: "read it",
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
      checks: {},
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
    return JSON.stringify({
      summary: `Adds ${file}.`,
      annotations: [{ file, range: { startLine: 1, endLine: 1 }, kind: "block", text: `Starts ${file}.` }],
      whyNotes: [],
      unitTests: [],
      next: body.includes("This is the last chunk.") ? null : { summary: "Builds on it.", connectsVia: "sum()" },
    });
  }
  throw new Error(`unexpected prompt: ${body.slice(0, 200)}`);
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-cli-"));
  dirs.push(dir);
  return dir;
}

function makeIo(cwd: string): Io & { lines: string[]; errors: string[]; stdin: { text: string } } {
  const lines: string[] = [];
  const errors: string[] = [];
  const stdin = { text: "" };
  return {
    cwd,
    env: { PATH: process.env.PATH },
    out: (l) => lines.push(l),
    err: (l) => errors.push(l),
    fetch: fakeModelServer(reply).fetch,
    readStdin: async () => stdin.text,
    lines,
    errors,
    stdin,
  };
}

/** A pro-mode project (line budget 200, no quizzes) with chunk 001 (src/sum.mjs) presented and waiting. */
async function presentedProject(): Promise<ReturnType<typeof makeIo>> {
  const io = makeIo(await tempDir());
  expect(await run(["init", "--mode", "pro"], io)).toBe(0);
  const store = new HarnessStore(io.cwd);
  const model = { provider: "openai-compatible" as const, model: "fake", baseUrl: "http://localhost:1/v1" };
  await store.writeConfig({
    ...(await store.readConfig()),
    // These tests script the answer key and a plan cut from it.
    chunking: "answer-key",
    models: { planner: model, chunker: model, explainer: model },
  });
  for (const step of [["spec", "sum numbers"], ["approve"], ["plan"], ["approve"]]) {
    expect(await run(step, io)).toBe(0);
  }
  expect(io.errors).toEqual([]);
  expect((await store.readCursor()).phase).toBe("AWAIT_DECISION");
  io.lines.length = 0;
  return io;
}

/** Runs `larkcode hook pre-tool-use` for one tool call, as Claude Code would. */
async function preToolUse(
  io: ReturnType<typeof makeIo>,
  toolName: string,
  toolInput: Record<string, unknown>,
): Promise<{ code: number; output: unknown }> {
  io.lines.length = 0;
  io.stdin.text = JSON.stringify({
    session_id: "abc",
    transcript_path: "/tmp/t.jsonl",
    cwd: io.cwd,
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
  });
  const code = await run(["hook", "pre-tool-use"], io);
  return { code, output: io.lines.length === 0 ? undefined : JSON.parse(io.lines.join("\n")) };
}

const denial = (reason: unknown) => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
});
const lines = (count: number) => Array.from({ length: count }, (_, i) => `export const v${i} = ${i};\n`).join("");

describe("larkcode hook pre-tool-use", () => {
  it("stays silent for a small Edit to the current chunk's file", async () => {
    const io = await presentedProject();

    const result = await preToolUse(io, "Edit", {
      file_path: join(io.cwd, "src", "sum.mjs"),
      old_string: "a + b",
      new_string: "b + a",
    });

    expect(result).toEqual({ code: 0, output: undefined });
  });

  it("denies a Write to a file outside the current chunk, with the reason for Claude", async () => {
    const io = await presentedProject();

    const result = await preToolUse(io, "Write", { file_path: join(io.cwd, "src", "main.mjs"), content: MAIN });

    expect(result).toEqual({
      code: 0,
      output: denial(expect.stringContaining('src/main.mjs isn\'t part of the current chunk ("Chunk 001")')),
    });
  });

  it("denies a MultiEdit that takes the chunk over its line budget", async () => {
    const io = await presentedProject();

    const result = await preToolUse(io, "MultiEdit", {
      file_path: "src/sum.mjs",
      edits: [
        { old_string: SUM, new_string: `${SUM}${lines(110)}` },
        { old_string: "export const v109", new_string: `${lines(110)}export const v109` },
      ],
    });

    expect(result.output).toEqual(denial(expect.stringContaining("220 changed lines")));
  });

  it("denies a NotebookEdit outside the chunk", async () => {
    const io = await presentedProject();

    const result = await preToolUse(io, "NotebookEdit", { notebook_path: join(io.cwd, "analysis.ipynb") });

    expect(result.output).toEqual(denial(expect.stringContaining("analysis.ipynb isn't part of the current chunk")));
  });

  it("ignores tools that don't write files", async () => {
    const io = await presentedProject();

    expect(await preToolUse(io, "Bash", { command: "rm -rf src" })).toEqual({ code: 0, output: undefined });
  });

  it("denies every edit and shell command in explain mode, set with larkcode chat-mode", async () => {
    const io = await presentedProject();
    expect(await run(["chat-mode", "explain"], io)).toBe(0);
    expect(io.lines).toEqual([
      "Chat mode: explain (read-only: LarkCode only explains, and nothing in the project changes).",
    ]);

    const edit = await preToolUse(io, "Edit", {
      file_path: join(io.cwd, "src", "sum.mjs"),
      old_string: "a + b",
      new_string: "b + a",
    });
    expect(edit.output).toEqual(denial(expect.stringContaining("Explain mode is read-only")));
    const shell = await preToolUse(io, "Bash", { command: "rm -rf src" });
    expect(shell.output).toEqual(denial(expect.stringContaining("won't run shell commands")));
    const chained = await preToolUse(io, "Bash", { command: "larkcode status && rm -rf src" });
    expect(chained.output).toEqual(denial(expect.stringContaining("won't run shell commands")));
    // The way out stays open.
    expect(await preToolUse(io, "Bash", { command: "larkcode chat-mode code" })).toEqual({
      code: 0,
      output: undefined,
    });
    // CLI commands that would change the session are refused too, and status says why.
    io.lines.length = 0;
    expect(await run(["approve"], io)).toBe(1);
    expect(io.errors.join("\n")).toContain("Explain mode is read-only");
    expect(await run(["status"], io)).toBe(0);
    expect(io.lines).toContainEqual(expect.stringContaining("Chat mode: explain"));

    expect(await run(["chat-mode", "code"], io)).toBe(0);
    expect(await preToolUse(io, "Bash", { command: "ls" })).toEqual({ code: 0, output: undefined });
  });

  it("refuses an unknown chat mode", async () => {
    const io = await presentedProject();
    expect(await run(["chat-mode", "agent"], io)).toBe(1);
    expect(io.errors).toEqual(['larkcode: chat-mode takes code, plan, explain, not "agent"']);
  });

  it("stays silent outside a LarkCode project", async () => {
    const io = makeIo(await tempDir());

    const result = await preToolUse(io, "Write", { file_path: join(io.cwd, "a.mjs"), content: lines(500) });

    expect(result).toEqual({ code: 0, output: undefined });
  });

  it("denies project code before the plan exists", async () => {
    const io = makeIo(await tempDir());
    expect(await run(["init"], io)).toBe(0);

    const result = await preToolUse(io, "Write", { file_path: join(io.cwd, "src", "a.mjs"), content: SUM });

    expect(result.output).toEqual(denial(expect.stringContaining("the LarkCode session is at SPEC")));
  });

  it("denies the write when LarkCode's state can't be read", async () => {
    const io = await presentedProject();
    await writeFile(join(projectStateDir(io.cwd), "cursor.json"), "{ not json");

    const result = await preToolUse(io, "Write", { file_path: join(io.cwd, "src", "sum.mjs"), content: SUM });

    expect(result.output).toEqual(denial(expect.stringMatching(/^LarkCode couldn't check this write: .*cursor\.json/)));
  });

  it("reports input it can't read as an error", async () => {
    const io = makeIo(await tempDir());
    io.stdin.text = "not json";

    expect(await run(["hook", "pre-tool-use"], io)).toBe(1);
    expect(io.errors[0]).toMatch(/^larkcode: hook input isn't JSON/);
  });

  it("denies a tool call it doesn't understand inside a project, and ignores it elsewhere", async () => {
    const io = makeIo(await tempDir());

    expect(await preToolUse(io, "Write", { path: "a.mjs" })).toEqual({ code: 0, output: undefined });

    expect(await run(["init"], io)).toBe(0);
    expect(await preToolUse(io, "Write", { path: "a.mjs" })).toEqual({
      code: 0,
      output: denial(expect.stringMatching(/^LarkCode couldn't check this write: Unexpected Write tool input:/)),
    });
    expect(io.errors).toEqual([]);
  });

  it("refuses an unknown event", async () => {
    const io = makeIo(await tempDir());

    expect(await run(["hook", "post-tool-use"], io)).toBe(1);
    expect(io.errors).toEqual(["larkcode: hook takes one event: pre-tool-use or session-start"]);
  });
});

describe("larkcode hook session-start", () => {
  it("gives Claude the protocol and where the session is", async () => {
    const io = await presentedProject();
    io.stdin.text = JSON.stringify({ hook_event_name: "SessionStart", cwd: io.cwd, source: "startup" });

    expect(await run(["hook", "session-start"], io)).toBe(0);

    const output = JSON.parse(io.lines.join("\n"));
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    const context: string = output.hookSpecificOutput.additionalContext;
    expect(context.startsWith(AGENT_NOTES)).toBe(true);
    expect(context).toContain("Phase: AWAIT_DECISION");
    expect(context).toContain("This chunk changes src/sum.mjs (line budget 200).");
  });

  it("stays silent outside a LarkCode project", async () => {
    const io = makeIo(await tempDir());
    io.stdin.text = JSON.stringify({ hook_event_name: "SessionStart", cwd: io.cwd });

    expect(await run(["hook", "session-start"], io)).toBe(0);
    expect(io.lines).toEqual([]);
  });
});

describe("larkcode status --json", () => {
  it("prints the phase, plan progress, current chunk and next step", async () => {
    const io = await presentedProject();

    expect(await run(["status", "--json"], io)).toBe(0);

    expect(JSON.parse(io.lines.join("\n"))).toEqual({
      phase: "AWAIT_DECISION",
      plan: { total: 2, approved: 0, skipped: 0 },
      chunk: { id: "001", title: "Chunk 001", status: "presented", files: ["src/sum.mjs"], lineBudget: 200 },
      next: expect.stringMatching(/^Review the chunk/),
      stateDir: projectStateDir(io.cwd),
    });
  });
});

describe("larkcode init --agent-notes", () => {
  it("adds LarkCode's instructions for agents to AGENTS.md", async () => {
    const io = makeIo(await tempDir());

    expect(await run(["init", "--agent-notes"], io)).toBe(0);

    expect(io.lines).toContain("Created AGENTS.md with instructions for AI coding agents");
    expect(await readFile(join(io.cwd, "AGENTS.md"), "utf8")).toContain(AGENT_NOTES);
  });
});

describe("applyEdits", () => {
  it("replaces the first occurrence, or every one with replace_all", () => {
    expect(applyEdits("a a a", [{ old_string: "a", new_string: "b" }])).toBe("b a a");
    expect(applyEdits("a a a", [{ old_string: "a", new_string: "b", replace_all: true }])).toBe("b b b");
  });

  it("applies edits in order, each to the result of the last", () => {
    expect(
      applyEdits("one", [
        { old_string: "one", new_string: "two" },
        { old_string: "two", new_string: "three" },
      ]),
    ).toBe("three");
  });

  it("keeps $ patterns in the new text literal", () => {
    expect(applyEdits("x", [{ old_string: "x", new_string: "$&$1" }])).toBe("$&$1");
  });

  it("creates a missing file from an empty old_string", () => {
    expect(applyEdits(undefined, [{ old_string: "", new_string: "new\n" }])).toBe("new\n");
  });

  it("gives up when the text to replace isn't there", () => {
    expect(applyEdits("abc", [{ old_string: "z", new_string: "y" }])).toBeUndefined();
    expect(applyEdits(undefined, [{ old_string: "a", new_string: "b" }])).toBeUndefined();
    expect(applyEdits("abc", [{ old_string: "", new_string: "y" }])).toBeUndefined();
  });
});
