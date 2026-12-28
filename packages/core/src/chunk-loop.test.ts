import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProviderRequestError, type TextResponse, type ToolCall } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { canLoop, MAX_LOOP_TURNS } from "./chunk-loop.js";
import type { DeliveryEvent } from "./chunk-writer.js";
import {
  explanationReply,
  filesReply,
  justInTimeProject,
  passingLogicReviews,
  presentChunk,
  SUM_V1,
  skippingExplore,
} from "./test-fixtures.js";
import { git, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = process.env;
const SUM = "src/sum.mjs";

let calls = 0;
const call = (name: string, input: unknown = {}): ToolCall => ({ id: `call-${++calls}`, name, input });
/** A reply that calls tools. */
const uses = (...toolCalls: ToolCall[]): Partial<TextResponse> => ({ toolCalls, finishReason: "tool-calls" });
const write = (path: string, content: string) => call("write_file", { path, content });

/**
 * Delivers the project's next chunk with a chunker that can use tools and answers with `replies` in order. `refuses`
 * makes its API turn tools down.
 */
async function deliver(
  root: string,
  replies: Array<string | Partial<TextResponse>>,
  { refuses = false, id = `fake:loop-${++calls}`, maxContext = 200_000 } = {},
) {
  const chunker = scriptedProvider(replies, { toolCalls: true, maxContext });
  const explainer = scriptedProvider([explanationReply(SUM, 1, true)]);
  const asked = { withTools: 0 };
  const provider = passingLogicReviews(
    skippingExplore({
      ...chunker.provider,
      id,
      generateText: async (request) => {
        if (request.tools) asked.withTools += 1;
        if (request.tools && refuses) {
          throw new ProviderRequestError(id, "request failed: no tools here", { isRefused: true });
        }
        return chunker.provider.generateText(request);
      },
    }),
  );
  const events: DeliveryEvent[] = [];
  const notes: string[] = [];
  const presented = await withActivity(
    (activity) => activity.isNote && notes.push(activity.message),
    () =>
      presentChunk(root, {
        providerFor: (role: Role) => (role === "explainer" ? explainer.provider : provider),
        env,
        onProgress: (event) => events.push(event),
      }),
  );
  /** What the tools called in request `n - 1` gave back. */
  const results = (n: number) => chunker.requests[n]?.messages.at(-1)?.toolResults ?? [];
  return { presented, chunker, events, notes, results, asked, id };
}

const readSum = (root: string) => readFile(join(root, SUM), "utf8");

describe("a chunk written in a loop", () => {
  it("looks, changes files, runs the checks, fixes what fails and hands over, all before the user's files change", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker, results, notes, events } = await deliver(root, [
      { ...uses(call("list_files"), call("search", { pattern: "syntax" })), text: "I'll see what's here first." },
      uses(write(SUM, 'import "./missing.mjs";\n')),
      uses(call("run_checks")),
      uses(call("edit_file", { path: SUM, edits: [{ find: 'import "./missing.mjs";\n', replace: SUM_V1 }] })),
      uses(call("read_file", { path: SUM }), call("run_checks")),
      uses(call("finish")),
    ]);

    expect(results(1)[0]?.output).toContain("build.mjs");
    expect(results(3)[0]?.output).toMatch(/The build command .* exited with code 1[\s\S]*missing\.mjs/);
    expect(results(5).map((result) => result.output)).toEqual([
      `${SUM}, lines 1-1 of 1:\n1| ${SUM_V1.trim()}`,
      "Everything passes (build).",
    ]);
    expect(await readSum(root)).toBe(SUM_V1);
    expect(notes).toContain("I'll see what's here first.");
    // One attempt, however many steps it took; and the check LarkCode makes at the end reuses the model's last run.
    expect(events.filter((event) => event.type === "chunk-rewriting")).toHaveLength(1);
    expect(events.some((event) => event.type === "chunk-rewrite-failed")).toBe(false);
    expect(chunker.requests[0]?.system).toContain("`edit_file`");
    expect(chunker.requests[0]?.system).not.toContain("with either `edits` or `content`");
  });

  it("goes on in the same conversation when LarkCode finds the handed-over chunk wrong", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker, events } = await deliver(root, [
      uses(write(SUM, `${SUM_V1}export const MAX_TERMS = 10;\n`), call("finish")),
      uses(write(SUM, SUM_V1), call("finish", { diagnosis: "Nothing used the constant." })),
    ]);

    const second = chunker.requests[1]?.messages ?? [];
    expect(second.at(-1)?.content).toContain("MAX_TERMS (const in src/sum.mjs) is new in this chunk");
    expect(second.at(-1)?.toolResults?.map((result) => result.name)).toEqual(["write_file", "finish"]);
    expect(second.slice(0, -2)).toEqual(chunker.requests[0]?.messages);
    expect(events.filter((event) => event.type === "chunk-rewrite-failed")).toHaveLength(1);
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("tells the model what is wrong with a call instead of failing", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { results } = await deliver(root, [
      uses(
        call("read_file", { file: SUM }),
        call("read_file", { path: "nowhere.mjs" }),
        call("open_file", {}),
        write("src/other.mjs", "mine now"),
        write("../outside.mjs", "x"),
        write(".git/config", "x"),
        { ...call("write_file", {}), problem: "arguments aren't JSON" },
      ),
      uses(call("finish")),
      uses(call("edit_file", { path: SUM, edits: [{ find: "a", replace: "b" }] }), call("finish")),
      uses(write(SUM, SUM_V1), call("finish")),
    ]);

    const outputs = results(1).map((result) => result.output);
    expect(outputs[0]).toContain("This call to read_file can't be run");
    expect(outputs[1]).toContain("No file nowhere.mjs");
    expect(outputs[2]).toContain("no tool called open_file");
    expect(outputs[3]).toContain("isn't one of this chunk's files");
    expect(outputs[4]).toContain("can't be run");
    expect(outputs[5]).toContain("must not be inside");
    expect(outputs[6]).toContain("arguments aren't JSON");
    expect(results(2)[0]?.output).toContain("You haven't changed any file");
    expect(results(3).map((result) => result.output)).toEqual([
      `${SUM} doesn't exist. Create it with write_file.`,
      expect.stringContaining("another call in this reply failed"),
    ]);
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("says when a check failed the same way before the chunk", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "zz-legacy.mjs"), 'throw new Error("legacy is broken");\n');
    const { results } = await deliver(root, [uses(write(SUM, SUM_V1), call("run_checks")), uses(call("finish"))]);
    expect(results(1)[1]?.output).toContain("it failed the same way before this chunk");
  });

  it("clears old tool output when the conversation nears the model's context window", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await writeFile(join(root, "long.txt"), `${"some words here. ".repeat(800)}\n`);
    const read = (n: number) => uses(call("search", { pattern: `words|${n}`, path: "long.txt" }));
    const { chunker } = await deliver(
      root,
      [...Array.from({ length: 14 }, (_, n) => read(n)), uses(write(SUM, SUM_V1), call("finish"))],
      { maxContext: 64_000 },
    );
    const outputs = chunker.requests.at(-1)?.messages.flatMap((message) => message.toolResults ?? []) ?? [];
    expect(outputs[0]?.output).toMatch(/^\(Cleared to make room/);
    expect(outputs.at(-1)?.output).toContain("some words here");
  });
});

describe("a model that can't work in a loop", () => {
  const whole = JSON.stringify(filesReply({ [SUM]: SUM_V1 }));

  it("answers in one reply when its API refuses tools, and isn't offered them again", async () => {
    const first = await justInTimeProject(await tempDir());
    const { notes, asked, id } = await deliver(first.root, [whole], { refuses: true });
    expect(asked.withTools).toBe(1);
    expect(notes).toEqual([expect.stringMatching(/doesn't take tools here, so I'm asking it for the whole chunk/)]);
    expect(await readSum(first.root)).toBe(SUM_V1);

    const second = await justInTimeProject(await tempDir());
    const again = await deliver(second.root, [whole], { refuses: true, id });
    expect(again.asked.withTools).toBe(0);
    expect(await readSum(second.root)).toBe(SUM_V1);
  });

  it("answers in one reply when it only talks", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { notes, chunker } = await deliver(root, [...Array(4).fill("Sure! Here is my plan."), whole]);
    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("Keep working with the tools");
    expect(notes.at(-1)).toContain("isn't getting anywhere working step by step");
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("keeps what it changed when it never says it is done", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const looks = Array.from({ length: MAX_LOOP_TURNS - 1 }, (_, n) => uses(call("search", { pattern: `x${n}` })));
    const { chunker } = await deliver(root, [uses(write(SUM, SUM_V1)), ...looks]);
    expect(chunker.requests).toHaveLength(MAX_LOOP_TURNS);
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("is stopped from making the same call over and over", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const same = Array.from({ length: 7 }, () => uses(call("list_files")));
    const { results, notes } = await deliver(root, [...same, whole]);
    expect(results(4)[0]?.output).toContain("made this exact call several times");
    expect(notes.at(-1)).toContain("isn't getting anywhere");
  });

  it("isn't given one with a small context window, an API without tools, or the setting off", async () => {
    expect(canLoop(scriptedProvider([], { toolCalls: true, maxContext: 8_192 }).provider)).toBe(false);
    expect(canLoop(scriptedProvider([]).provider)).toBe(false);
    expect(canLoop(scriptedProvider([], { toolCalls: true }).provider)).toBe(true);

    const { root, store } = await justInTimeProject(await tempDir());
    await store.writeConfig({ ...(await store.readConfig()), chunks: { loop: false, review: true } });
    const { asked } = await deliver(root, [whole]);
    expect(asked.withTools).toBe(0);
    expect(git(root, "status", "--porcelain")).toContain("src/");
  });
});
