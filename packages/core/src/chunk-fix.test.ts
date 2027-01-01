import type { ToolCall } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { writeAlternative } from "./alternative.js";
import { NotTheCodeError } from "./bug-hunt.js";
import { CheckWorktree } from "./checks.js";
import type { FileContent } from "./git.js";
import { GitHelper } from "./git.js";
import { diagnosisReply, git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const SERVER = "export const port = 1;\nexport const host = 'localhost';\n";
const PAGE = "export const page = 'hello';\n";
const EDIT = { find: "port = 1", replace: "port = 3000" };

/** The tests fail while the server's code says "broken". */
const TEST = "if (require('fs').readFileSync('src/server.mjs', 'utf8').includes('broken')) throw new Error('it broke')";

const reply = (files: unknown[]) =>
  JSON.stringify({ approach: "Uses port 3000.", title: "Serve the page", intent: "A server.", files });

/** A project whose chunk (two new files) the user sent back, to be fixed on `base` files. */
async function sentBack(base: FileContent[] = []) {
  const root = await makeRepoWithCommit(await tempDir());
  const helper = new GitHelper(root);
  const before = await helper.commitFiles({
    base: git(root, "rev-parse", "HEAD"),
    files: [{ path: "src/x.test.mjs", content: "// checks the server\n" }],
    message: "before",
  });
  const shown = await helper.commitFiles({
    base: before,
    files: [
      { path: "src/server.mjs", content: SERVER },
      { path: "src/page.mjs", content: PAGE },
    ],
    message: "the chunk",
  });
  const chunk: PlanChunk = {
    id: "001",
    title: "Serve the page",
    intent: "A server.",
    files: ["src/server.mjs", "src/page.mjs"],
    estLines: 3,
    dependsOn: [],
    verify: "node src/server.mjs",
    status: "pending",
    attempts: [{ summary: "A server and a page.", reason: "The port should be 3000.", kind: "fix", sha: shown }],
    boilerplate: false,
  };
  const baseSha =
    base.length === 0 ? before : await helper.commitFiles({ base: before, files: base, message: "since then" });
  const fix = async (chunker: ReturnType<typeof scriptedProvider>) => {
    const worktree = new CheckWorktree(helper, {
      checks: { test: [process.execPath, "-e", TEST] },
      env: { PATH: process.env.PATH ?? "" },
    });
    try {
      const { appliedSha } = await writeAlternative({
        chunker: chunker.provider,
        git: helper,
        worktree,
        baseSha,
        input: {
          spec: "# Spec",
          conventions: "# Conventions",
          chunk,
          rejected: chunk.attempts.map((attempt) => ({ attempt, patch: "the old diff" })),
          files: [],
          laterChunks: [],
          // Far less than the chunk has, which is no concern of a fix.
          budget: { targetMin: 1, targetMax: 1, boilerplateMax: 1 },
        },
        onProgress: () => {},
      });
      return (path: string) => helper.showFile(appliedSha, path);
    } finally {
      await worktree.dispose();
    }
  };
  return { fix };
}

describe("a fix to the chunk the user sent back", () => {
  it("goes on from the chunk's own files, and keeps those the fix doesn't touch", async () => {
    const { fix } = await sentBack();
    const chunker = scriptedProvider([reply([{ path: "src/server.mjs", edits: [EDIT] }])]);

    const fileOf = await fix(chunker);

    expect(await fileOf("src/server.mjs")).toBe(SERVER.replace("1", "3000"));
    expect(await fileOf("src/page.mjs")).toBe(PAGE);
    expect(chunker.requests).toHaveLength(1);
    const request = chunker.requests[0];
    expect(request?.json?.name).toBe("chunk_fix");
    expect(request?.system).toContain("Check the fix where the user saw the problem");
    expect(request?.messages[0]?.content).toContain(`<file path="src/server.mjs">\n${SERVER}`);
    expect(request?.messages[0]?.content).toContain("What the user wants fixed:\nThe port should be 3000.");
  });

  it("hands a failing test back with the last try in place, and never asks for a shorter chunk", async () => {
    const { fix } = await sentBack();
    const chunker = scriptedProvider([
      reply([{ path: "src/server.mjs", edits: [{ find: "port = 1", replace: "port = 'broken'" }] }]),
      diagnosisReply(),
      reply([{ path: "src/server.mjs", edits: [{ find: "'broken'", replace: "3000" }] }]),
    ]);

    const fileOf = await fix(chunker);

    expect(await fileOf("src/server.mjs")).toBe(SERVER.replace("1", "3000"));
    expect(await fileOf("src/page.mjs")).toBe(PAGE);
    const last = chunker.requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(last).toContain("port = 'broken'");
    expect(last).toMatch(/It didn't pass LarkCode's checks:[\s\S]*the tests fail/);
    for (const { messages } of chunker.requests) {
      expect(messages.map((message) => message.content).join("\n")).not.toMatch(/budget|smaller chunks/);
    }
  });

  it("lets a model that works in steps edit the chunk's files", async () => {
    const { fix } = await sentBack();
    const uses = (...toolCalls: ToolCall[]) => ({ toolCalls, finishReason: "tool-calls" as const });
    const chunker = scriptedProvider(
      [
        uses({ id: "1", name: "edit_file", input: { path: "src/server.mjs", edits: [EDIT] } }),
        uses({ id: "2", name: "finish", input: { approach: "Uses port 3000." } }),
      ],
      { toolCalls: true, maxContext: 200_000 },
    );

    const fileOf = await fix(chunker);

    expect(await fileOf("src/server.mjs")).toBe(SERVER.replace("1", "3000"));
    expect(await fileOf("src/page.mjs")).toBe(PAGE);
  });

  describe("when the code turns out to work", () => {
    const uses = (...toolCalls: ToolCall[]) => ({ toolCalls, finishReason: "tool-calls" as const });
    const LOOP = { toolCalls: true, maxContext: 200_000 };
    const FOUND = "The port is 3000 already. Start your app again.";
    const claim = (id: string) => uses({ id, name: "finish", input: { notTheCode: FOUND } });

    it("ends without a change and says why, once the model has run something", async () => {
      const { fix } = await sentBack();
      const chunker = scriptedProvider([uses({ id: "1", name: "run_checks", input: {} }), claim("2")], LOOP);

      await expect(fix(chunker)).rejects.toThrow(new NotTheCodeError(FOUND));

      expect(chunker.requests).toHaveLength(2);
      expect(chunker.requests[0]?.system).toContain("See the problem happen before you change anything");
      expect(chunker.requests[0]?.system).toContain("`notTheCode`");
    });

    it("has a model that ran nothing try first, and then takes its word", async () => {
      const { fix } = await sentBack();
      const chunker = scriptedProvider([claim("1"), claim("2")], LOOP);

      await expect(fix(chunker)).rejects.toThrow(new NotTheCodeError(FOUND));

      expect(chunker.requests[1]?.messages.at(-1)?.toolResults?.[0]?.output).toContain("You haven't run anything");
    });

    it("doesn't take it from a model that changed the files", async () => {
      const { fix } = await sentBack();
      const edit = { id: "1", name: "edit_file", input: { path: "src/server.mjs", edits: [EDIT] } };
      const chunker = scriptedProvider(
        [uses(edit), claim("2"), uses({ id: "3", name: "finish", input: { approach: "Uses port 3000." } })],
        LOOP,
      );

      const fileOf = await fix(chunker);

      expect(chunker.requests[2]?.messages.at(-1)?.toolResults?.[0]?.output).toContain("You changed files");
      expect(await fileOf("src/server.mjs")).toBe(SERVER.replace("1", "3000"));
    });
  });

  it("shows such a model a file as it was before the chunk, to put something back", async () => {
    const { fix } = await sentBack();
    const chunker = scriptedProvider(
      [
        {
          toolCalls: [
            { id: "1", name: "read_file", input: { path: "src/server.mjs", before: true } },
            { id: "2", name: "read_file", input: { path: "src/server.mjs" } },
            { id: "3", name: "edit_file", input: { path: "src/server.mjs", edits: [EDIT] } },
          ],
          finishReason: "tool-calls",
        },
        { toolCalls: [{ id: "4", name: "finish", input: {} }], finishReason: "tool-calls" },
      ],
      { toolCalls: true, maxContext: 200_000 },
    );

    await fix(chunker);

    const [before, now] = chunker.requests[1]?.messages.at(-1)?.toolResults ?? [];
    expect(before?.output).toContain("No file src/server.mjs");
    expect(now?.output).toContain("port = 1");
  });

  it("keeps the edits of a model that never says it is done, rather than ask for the chunk again", async () => {
    const { fix } = await sentBack();
    const edit = { id: "1", name: "edit_file", input: { path: "src/server.mjs", edits: [EDIT] } };
    const chunker = scriptedProvider(
      [{ toolCalls: [edit], finishReason: "tool-calls" }, ...Array(4).fill("The port is 3000 now.")],
      { toolCalls: true, maxContext: 200_000 },
    );

    const fileOf = await fix(chunker);

    expect(await fileOf("src/server.mjs")).toBe(SERVER.replace("1", "3000"));
    expect(await fileOf("src/page.mjs")).toBe(PAGE);
  });

  it("writes the chunk again when the project's own copy of its files has changed since", async () => {
    const { fix } = await sentBack([{ path: "src/server.mjs", content: "// the user's own\n" }]);
    const chunker = scriptedProvider([reply([{ path: "src/server.mjs", content: SERVER.replace("1", "3000") }])]);

    await fix(chunker);

    expect(chunker.requests[0]?.json?.name).toBe("chunk_alternative");
  });
});
