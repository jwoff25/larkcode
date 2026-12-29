import type { ToolCall } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { defaultConfig, type PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { chunkGeneratePrompt } from "./chunk-generate.js";
import { FilesWriter } from "./files-writer.js";
import { GitHelper } from "./git.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const FILE = "src/a.mjs";
const EXTRA = "src/extra.mjs";
let calls = 0;
const call = (name: string, input: unknown = {}): ToolCall => ({ id: `call-${++calls}`, name, input });
/** A reply that calls `toolCalls`, then finishes. */
const finishes = (...toolCalls: ToolCall[]) => ({
  toolCalls: [...toolCalls, call("finish")],
  finishReason: "tool-calls" as const,
});
const writes = (content: string) => finishes(call("write_file", { path: FILE, content }));

async function writerWith(replies: Parameters<typeof scriptedProvider>[0]) {
  const root = await tempDir();
  await makeRepoWithCommit(root);
  const chunk: PlanChunk = {
    id: "001",
    title: "Add a",
    intent: "Adds a.",
    files: [FILE, EXTRA],
    estLines: 1,
    dependsOn: [],
    verify: "Look.",
    status: "pending",
    attempts: [],
    boilerplate: false,
  };
  const model = scriptedProvider(replies, { toolCalls: true });
  const writer = new FilesWriter(chunkGeneratePrompt(chunk), {
    provider: model.provider,
    git: new GitHelper(root),
    baseSha: git(root, "rev-parse", "HEAD").trim(),
    worktree: {
      run: async () => ({ ok: true, passed: [], skipped: [] }),
      runCommandAt: () => Promise.reject(new Error("no commands here")),
      commandFor: () => undefined,
    },
    onChecking: () => {},
  });
  const input = {
    spec: "# A",
    lld: "",
    conventions: "",
    chunk,
    position: { index: 1, total: 1 },
    laterChunks: [],
    project: "",
    files: [],
    checks: undefined,
    budget: defaultConfig("learn").budget,
  };
  return { writer, input, requests: model.requests };
}

describe("FilesWriter", () => {
  it("goes on in the same conversation while the attempt to fix is the one it left", async () => {
    const { writer, input, requests } = await writerWith([writes("first\n"), writes("second\n")]);
    const previous = await writer.write(input);
    const fixed = await writer.write({ ...input, problems: { previous, issues: ["Wrong."] } });
    expect(fixed.files).toEqual([{ path: FILE, content: "second\n" }]);
    expect(requests[1]?.messages.slice(0, 1)).toEqual(requests[0]?.messages);
    expect(requests[1]?.messages.at(-1)?.toolResults).toHaveLength(2);
  });

  it("starts again from an earlier attempt when the one after it was dropped", async () => {
    const { writer, input, requests } = await writerWith([writes("first\n"), writes("second\n"), writes("third\n")]);
    const kept = await writer.write(input);
    await writer.write({ ...input, problems: { previous: kept, issues: ["Wrong."] } });
    await writer.write({ ...input, problems: { previous: kept, issues: ["Ugly."] } });
    const last = JSON.stringify(requests[2]?.messages);
    expect(last).toContain("Ugly.");
    expect(last).toContain("first");
    expect(last).not.toContain("second");
  });

  it("leaves out a file the model took back in a fix", async () => {
    const { writer, input } = await writerWith([
      finishes(
        call("write_file", { path: FILE, content: "a\n" }),
        call("write_file", { path: EXTRA, content: "unused\n" }),
      ),
      finishes(call("delete_file", { path: EXTRA })),
    ]);
    const previous = await writer.write(input);
    const fixed = await writer.write({ ...input, problems: { previous, issues: ["Nothing uses extra.mjs."] } });
    expect(previous.files.map((file) => file.path)).toEqual([FILE, EXTRA]);
    expect(fixed).toEqual({ diagnosis: undefined, files: [{ path: FILE, content: "a\n" }] });
  });
});
