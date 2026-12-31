import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type ModelProvider,
  ProviderRequestError,
  type TextRequest,
  type TextResponse,
  type ToolCall,
} from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { canLoop, MAX_LOOP_TURNS } from "./chunk-loop.js";
import type { DeliveryEvent } from "./chunk-writer.js";
import { MAX_UNCACHED_LOOP_TOKENS } from "./loop-spending.js";
import { back } from "./rewind.js";
import { renderMocks } from "./screen-mocks.js";
import { approve } from "./session.js";
import {
  explanationReply,
  filesReply,
  justInTimeProject,
  logicReply,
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
  {
    refuses = false,
    id = `fake:loop-${++calls}`,
    maxContext = 200_000,
    isLocal = false,
    logicProblem = "",
    stalls = (): boolean => false,
    failure = { hasStalled: true } as { hasStalled?: boolean; hasBrokenOff?: boolean },
  } = {},
) {
  const chunker = scriptedProvider(replies, { toolCalls: true, maxContext });
  // Twice for a chunk that is changed after its review, which had been explained already.
  const explainer = scriptedProvider([explanationReply(SUM, 1, true), explanationReply(SUM, 1, true)]);
  const asked = { withTools: 0 };
  const reviews: TextRequest[] = [];
  const reviewing = logicProblem === "" ? passingLogicReviews : (reviewed: ModelProvider) => reviewed;
  const provider = reviewing(
    skippingExplore({
      ...chunker.provider,
      capabilities: { ...chunker.provider.capabilities, isLocal },
      id,
      generateText: async (request) => {
        if (logicProblem !== "" && request.json?.name === "logic_review") {
          reviews.push(request);
          // It looks again after the fixes.
          const isFixed = request.messages[0]?.content.includes("This is your second look.");
          const problem = { kind: "missing", file: SUM, quote: "", problem: logicProblem, evidence: "the intent" };
          return { text: logicReply(request, isFixed ? [] : [problem]), usage: {}, finishReason: "stop", warnings: [] };
        }
        if (request.tools && stalls()) {
          throw new ProviderRequestError("fake:model", "no reply for 180s", failure);
        }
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
  return { presented, chunker, explainer, events, notes, results, asked, id, reviews };
}

const readSum = (root: string) => readFile(join(root, SUM), "utf8");

/** Without the lean start, what LarkCode says after a step is a message of its own, not part of a tool's result. */
const FULL_START = { loop: true, review: true, lean: false };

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

  it("reminds a model that looks things up one by one to ask for several at once, once in a row of them", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker } = await deliver(root, [
      uses(call("list_files")),
      uses(call("read_file", { path: "build.mjs" })),
      uses(call("search", { pattern: "syntax" })),
      uses(write(SUM, SUM_V1), call("run_checks")),
      uses(call("finish")),
    ]);

    const reminded = (n: number) =>
      JSON.stringify(chunker.requests[n]?.messages.at(-1)).includes("looking things up one step at a time");
    expect([1, 2, 3, 4].map(reminded)).toEqual([false, true, false, false]);
  });

  it("tells a model that checks in a step of its own to do it in the reply with its changes, once", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker } = await deliver(root, [
      uses(write(SUM, SUM_V1)),
      uses(call("run_checks")),
      uses(write(SUM, `${SUM_V1}// again\n`)),
      uses(call("run_checks")),
      uses(call("finish")),
    ]);

    const reminded = (n: number) =>
      JSON.stringify(chunker.requests[n]?.messages.at(-1)).includes("end the reply that makes the last change");
    expect([1, 2, 3, 4].map(reminded)).toEqual([false, true, false, false]);
  });

  it("keeps notes the model writes to itself in tags out of the chat", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { notes } = await deliver(root, [
      { ...uses(write(SUM, SUM_V1)), text: "<analysis>Let me walk through it.</analysis>\nNow the checks." },
      { ...uses(call("finish")), text: "<analysis>\nLet me chronologically walk through the conversation" },
    ]);

    expect(notes).toContain("Now the checks.");
    expect(notes.join("\n")).not.toContain("walk through");
  });

  it("takes a file out of the project, and again when the kept chunk comes back", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await writeFile(join(root, "tailwind.config.ts"), "export default {};\n");
    const { presented } = await deliver(root, [
      uses(write(SUM, SUM_V1), call("delete_file", { path: "tailwind.config.ts" }), call("finish")),
    ]);
    const isThere = () => existsSync(join(root, "tailwind.config.ts"));
    expect(presented.chunk.changes.map((change) => change.file)).toEqual([SUM, "tailwind.config.ts"]);
    expect(isThere()).toBe(false);

    await back(root);
    expect(isThere()).toBe(true);
    await approve(root);
    await presentChunk(root, { providerFor: () => scriptedProvider([]).provider, env: process.env });
    expect(isThere()).toBe(false);
  });

  it("goes on in the same conversation when LarkCode finds the handed-over chunk wrong", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await store.writeConfig({ ...(await store.readConfig()), chunks: FULL_START });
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

  it("goes by the size the API reports, which counts thinking that LarkCode's estimate can't see", async () => {
    const { root } = await justInTimeProject(await tempDir());
    await writeFile(join(root, "long.txt"), `${"some words here. ".repeat(100)}\n`);
    const look = (n: number) => uses(call("search", { pattern: `words|${n}`, path: "long.txt" }));
    const { chunker } = await deliver(
      root,
      [
        ...Array.from({ length: 8 }, (_, n) => look(n)),
        { ...look(8), usage: { inputTokens: 160_000 } },
        uses(write(SUM, SUM_V1), call("finish")),
      ],
      { maxContext: 200_000 },
    );
    const outputs = chunker.requests.at(-1)?.messages.flatMap((message) => message.toolResults ?? []) ?? [];
    expect(outputs[0]?.output).toMatch(/^\(Cleared to make room/);
  });
});

describe("a model that goes silent or whose reply breaks off", () => {
  /** A chunker whose request `n` and the `times - 1` after it stall. */
  async function stalling(n: number, times: number, failure = {}) {
    const { root } = await justInTimeProject(await tempDir());
    let asked = 0;
    const stalls = () => {
      asked += 1;
      return asked >= n && asked < n + times;
    };
    const replies = [uses(write(SUM, SUM_V1)), uses(call("finish"))];
    return { root, delivered: deliver(root, replies, { stalls, failure }) };
  }

  it.each([{ hasStalled: true }, { hasBrokenOff: true }])(
    "is asked once more, with its work so far kept: %o",
    async (failure) => {
      const { root, delivered } = await stalling(2, 1, failure);
      const { notes } = await delivered;
      expect(notes).toContainEqual(expect.stringContaining("stopped answering, so I'm asking it again"));
      expect(await readSum(root)).toBe(SUM_V1);
    },
  );

  it("fails the chunk when it stays silent", async () => {
    const { delivered } = await stalling(2, 2, { hasStalled: true });
    await expect(delivered).rejects.toThrow("The chunker model failed. fake:model: no reply");
  });
});

describe("a chunk with a lean start", () => {
  const mocks = (["Lobby", "Editor"] as const).map((screen) => ({
    screen,
    html: `<h1>${screen} screen</h1>`,
    views: ["desktop" as const],
    caption: `The ${screen}.`,
  }));
  const SPEC = [
    "# Sums",
    "## Description\n\nAdds numbers.",
    "## Background\n\nPeople kept adding by hand.",
    `## Design direction\n\n${renderMocks(mocks)}`,
    "## House rules\n\nWritten by the user.",
  ].join("\n\n");

  /** `justInTimeProject` with the lean start on and a design of two mocks, of which the first chunk builds the Editor. */
  async function leanProject() {
    const project = await justInTimeProject(await tempDir());
    const { store } = project;
    await store.writeConfig({ ...(await store.readConfig()), chunks: { loop: true, review: true, lean: true } });
    await store.writeText("spec.md", SPEC);
    const plan = await store.readPlan();
    const chunks = plan.chunks.map((chunk, i) =>
      i === 0 ? { ...chunk, intent: "Builds the head of Mock 2." } : chunk,
    );
    await store.writePlan({ ...plan, chunks });
    return project;
  }

  it("begins with the designs the chunk needs and lets the model read the rest", async () => {
    const { root } = await leanProject();
    const { chunker, results } = await deliver(root, [
      uses(
        call("read_design", { part: "high level design: background" }),
        call("read_design", { part: "Mock 1: Lobby" }),
        call("read_design", { part: "Mock 9" }),
      ),
      uses(write(SUM, SUM_V1), call("finish")),
    ]);

    const first = chunker.requests[0]?.messages[0]?.content ?? "";
    expect(first).toContain("<h1>Editor screen</h1>");
    expect(first).toContain("Adds numbers.");
    expect(first).toContain("Written by the user.");
    expect(first).not.toContain("<h1>Lobby screen</h1>");
    expect(first).not.toContain("People kept adding by hand.");
    expect(first).toContain("- High Level Design: Background");
    expect(first).toContain("- Mock 1: Lobby");
    expect(chunker.requests[0]?.omitSkills).toContain("frontend-design");
    expect(chunker.requests.map((request) => request.languages)).toEqual([["javascript"], ["javascript"]]);
    const [background, lobby, unknown] = results(1).map((result) => result.output);
    expect(background).toContain("People kept adding by hand.");
    expect(lobby).toContain("<h1>Lobby screen</h1>");
    expect(unknown).toContain("There is no part called Mock 9");
    expect(chunker.requests[1]?.tools).toEqual(chunker.requests[0]?.tools);
  });

  it("gives a model that turns out not to take tools the designs in full", async () => {
    const { root } = await leanProject();
    const { chunker } = await deliver(root, [JSON.stringify(filesReply({ [SUM]: SUM_V1 }))], { refuses: true });
    const request = chunker.requests[0];
    expect(request?.messages[0]?.content).toContain("<h1>Lobby screen</h1>");
    expect(request?.messages[0]?.content).toContain("People kept adding by hand.");
    expect(request?.messages[0]?.content).not.toContain("read_design");
    expect(request?.omitSkills).toBeUndefined();
  });

  const reviewed = [uses(write(SUM, SUM_V1), call("finish")), uses(write(SUM, `// Adds.\n${SUM_V1}`), call("finish"))];

  it("has a review's fixes made in the conversation that wrote the chunk", async () => {
    const { root } = await leanProject();
    const { chunker } = await deliver(root, reviewed, { logicProblem: "It needs a comment." });
    const [first, second] = chunker.requests.map((request) => request.messages);
    expect(second?.slice(0, first?.length)).toEqual(first);
    // In the last tool's result: a new user message would cost some models their earlier thoughts, and the cache.
    expect(second?.at(-1)?.content).toBe("");
    expect(second?.at(-1)?.toolResults?.at(-1)?.output).toContain("It needs a comment.");
    expect(await readSum(root)).toBe(`// Adds.\n${SUM_V1}`);
  });

  it("keeps to the prompt cache, and gives the logic review the designs in full", async () => {
    const { root } = await leanProject();
    const { chunker, reviews } = await deliver(root, reviewed, { logicProblem: "It needs a comment." });
    expect(chunker.requests.every((request) => request.keepsCache)).toBe(true);
    // One request, so there is no cache to keep: stopped at the limit, it is asked again without thinking.
    expect(reviews[0]?.keepsCache).toBeUndefined();
    expect(reviews[0]?.messages[0]?.content).toContain("Adds numbers.");
    expect(reviews[0]?.messages[0]?.content).toContain("People kept adding by hand.");
  });

  it("explains the chunk while it is reviewed, and corrects that when the review changed it", async () => {
    const [kept, changed] = await Promise.all([leanProject(), leanProject()]);
    const first = await deliver(kept.root, [uses(write(SUM, SUM_V1), call("finish"))]);
    expect(first.explainer.requests).toHaveLength(1);
    const second = await deliver(changed.root, reviewed, { logicProblem: "It needs a comment." });
    expect(second.explainer.requests).toHaveLength(2);
    const asked = second.explainer.requests[1]?.messages[0]?.content;
    expect(asked).toContain("Correct the explanation where the fix makes it wrong");
    expect(asked).toContain("+// Adds.");
    expect(asked).toContain('"range":{"startLine":2,"endLine":2}');
  });

  it("takes a reply without a tool call as done once the checks have passed", async () => {
    const { root } = await leanProject();
    const { chunker, presented } = await deliver(root, [
      uses(write(SUM, SUM_V1)),
      "Let me see.",
      uses(call("run_checks")),
      "All done.",
    ]);
    expect(presented).toBeDefined();
    expect(chunker.requests).toHaveLength(4);
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("goes on in the same conversation after such a reply, with the review's problems in the last tool result", async () => {
    const { root } = await leanProject();
    const { chunker } = await deliver(
      root,
      [
        uses(write(SUM, SUM_V1), call("run_checks")),
        "All done.",
        uses(write(SUM, `// Adds.\n${SUM_V1}`), call("finish")),
      ],
      { logicProblem: "It needs a comment." },
    );
    const [before, after] = chunker.requests.slice(1).map((request) => request.messages);
    expect(after).toHaveLength(before?.length ?? 0);
    const [resultBefore, resultAfter] = [before, after].map(
      (messages) => messages?.at(-1)?.toolResults?.at(-1)?.output,
    );
    expect(resultAfter?.startsWith(resultBefore ?? "-")).toBe(true);
    expect(resultAfter).toContain("It needs a comment.");
    expect(await readSum(root)).toBe(`// Adds.\n${SUM_V1}`);
  });

  it("keeps the chunk from before the fixes when the model goes silent, and says so", async () => {
    const { root } = await leanProject();
    let asked = 0;
    const stalls = () => ++asked > 1;
    const { notes } = await deliver(root, reviewed, { logicProblem: "It needs a comment.", stalls });
    expect(notes).toContainEqual(expect.stringMatching(/^The fixes couldn't be finished \(.*no reply for 180s\)/));
    expect(notes.at(-1)).toMatch(/Still open, so have a look at them yourself:\n- .*It needs a comment\./);
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("can be turned off: a review's fixes start a conversation of their own, with every design", async () => {
    const { root, store } = await leanProject();
    await store.writeConfig({ ...(await store.readConfig()), chunks: FULL_START });
    const { chunker, reviews } = await deliver(root, reviewed, { logicProblem: "It needs a comment." });
    expect([...chunker.requests, ...reviews].some((request) => request.keepsCache)).toBe(false);
    expect(reviews[0]?.messages[0]?.content).toContain("People kept adding by hand.");
    expect(chunker.requests[0]?.messages[0]?.content).toContain("<h1>Lobby screen</h1>");
    expect(chunker.requests[0]?.omitSkills).toBeUndefined();
    expect(chunker.requests[1]?.messages[0]?.content).toContain("<h1>Lobby screen</h1>");
    expect(chunker.requests[1]?.messages.some((message) => message.toolResults !== undefined)).toBe(false);
  });
});

describe("a chunk whose model was stopped at the thinking limit", () => {
  const stopped = { stopped: { inputTokens: 1_000, outputTokens: 6_000 } };
  const look = (n: number) => uses(call("search", { pattern: `x${n}` }));
  const thinks = (requests: readonly TextRequest[]) => requests.map((request) => request.thinking !== false);

  it("carries out what it thought before it thinks again, until something is run", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker } = await deliver(root, [
      { ...look(1), ...stopped },
      uses(write(SUM, SUM_V1)),
      uses(call("run_checks")),
      uses(call("finish")),
    ]);
    expect(thinks(chunker.requests)).toEqual([true, false, false, true]);
  });

  it("may think again after a few steps", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker } = await deliver(root, [
      { ...look(1), ...stopped },
      ...[2, 3, 4, 5].map(look),
      uses(write(SUM, SUM_V1), call("finish")),
    ]);
    expect(thinks(chunker.requests)).toEqual([true, false, false, false, false, true]);
  });
});

describe("a chunk whose repeated input isn't cached", () => {
  const HALF = "export const half = true;\n";
  /** Two of these pass the limit. */
  const costly = { usage: { inputTokens: MAX_UNCACHED_LOOP_TOKENS * 0.6, cacheReadTokens: 0 } };
  const cached = { usage: { inputTokens: 120_000, cacheReadTokens: 115_000 } };
  const look = (n: number) => uses(call("search", { pattern: `x${n}` }));
  const saying = (notes: string[]) => notes.filter((note) => note.includes("in one go instead of step by step"));

  it("gives the model one more step, in the same conversation, once the chunk passes the limit", async () => {
    const { root, store } = await justInTimeProject(await tempDir());
    await store.writeConfig({ ...(await store.readConfig()), chunks: FULL_START });
    const { chunker, notes } = await deliver(root, [
      { ...look(1), ...costly },
      { ...look(2), ...costly },
      { ...uses(write(SUM, SUM_V1), call("finish")), ...costly },
    ]);
    expect(chunker.requests).toHaveLength(3);
    expect(chunker.requests[1]?.messages.at(-1)?.content).toBe("");
    expect(chunker.requests[2]?.messages.at(-1)?.content).toContain("This is your last step");
    expect(saying(notes)).toEqual([expect.stringContaining("600k input tokens at full price")]);
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("asks for the rest in one answer when that step doesn't finish, keeping what was done", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker } = await deliver(root, [
      { ...uses(write(SUM, HALF)), ...costly },
      { ...look(1), ...costly },
      { ...look(2), ...costly },
      JSON.stringify(filesReply({ [SUM]: SUM_V1 })),
    ]);
    expect(chunker.requests).toHaveLength(4);
    const last = chunker.requests[3];
    expect(last?.tools).toBeUndefined();
    expect(last?.messages.map((message) => message.content).join("\n")).toContain(JSON.stringify(HALF).slice(1, -1));
    expect(last?.messages.at(-1)?.content).toContain("You were stopped before you said the chunk was complete");
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("has later fixes answered in one reply too, without looking at the project again", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker, notes } = await deliver(root, [
      { ...look(1), ...costly },
      { ...uses(write(SUM, `${SUM_V1}export const MAX_TERMS = 10;\n`), call("finish")), ...costly },
      JSON.stringify(filesReply({ [SUM]: SUM_V1 })),
    ]);
    expect(chunker.requests).toHaveLength(3);
    expect(chunker.requests[2]?.tools).toBeUndefined();
    expect(chunker.requests[2]?.messages.at(-1)?.content).toContain("MAX_TERMS");
    expect(saying(notes)).toHaveLength(1);
    expect(await readSum(root)).toBe(SUM_V1);
  });

  it("counts a review's fixes together with the chunk", async () => {
    const { root } = await justInTimeProject(await tempDir());
    const { chunker } = await deliver(
      root,
      [
        { ...look(1), ...costly },
        { ...uses(write(SUM, SUM_V1), call("finish")), ...costly },
        JSON.stringify(filesReply({ [SUM]: `// Adds.\n${SUM_V1}` })),
      ],
      { logicProblem: "It needs a comment." },
    );
    expect(chunker.requests).toHaveLength(3);
    expect(chunker.requests[2]?.tools).toBeUndefined();
    expect(await readSum(root)).toBe(`// Adds.\n${SUM_V1}`);
  });

  it.each([
    ["the provider's cache serves the repeated part", cached, false],
    ["the model runs on the user's computer", costly, true],
  ])("goes on step by step when %s", async (_, usage, isLocal) => {
    const { root } = await justInTimeProject(await tempDir());
    const steps = [...Array.from({ length: 6 }, (_, n) => look(n)), uses(write(SUM, SUM_V1), call("finish"))];
    const { chunker, notes } = await deliver(
      root,
      steps.map((step) => ({ ...step, ...usage })),
      { isLocal },
    );
    expect(chunker.requests).toHaveLength(7);
    expect(saying(notes)).toEqual([]);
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

describe("run_test", () => {
  const trying = (expected: number) =>
    'import assert from "node:assert";\nimport { sum } from "./src/sum.mjs";\n' +
    `assert.equal(sum(2, 2), ${expected});\nconsole.log("adds");\n`;

  /** A lean project whose tests `node --test` runs, so that one can be run on its own. */
  async function testableProject() {
    const project = await justInTimeProject(await tempDir());
    const { store } = project;
    await store.writeConfig({
      ...(await store.readConfig()),
      chunks: { loop: true, review: true, lean: true },
      checks: { test: ["node", "--test"] },
    });
    return project;
  }

  it("runs a throwaway test on the model's changes and on the project before, and keeps it out of the chunk", async () => {
    const { root } = await testableProject();
    const { results } = await deliver(root, [
      uses(
        write(SUM, SUM_V1),
        call("run_test", { path: "try.test.mjs", content: trying(4) }),
        call("run_test", { path: "try.test.mjs", content: trying(5) }),
        call("run_test", { path: "try.test.mjs", content: trying(4), before: true }),
        call("run_test", { path: "nothing.test.mjs" }),
        call("run_test", { path: SUM, content: "x" }),
      ),
      uses(call("finish")),
    ]);
    const outputs = results(1)
      .slice(1)
      .map((result) => result.output);
    expect(outputs[0]).toMatch(/^It passes on your changes:/);
    expect(outputs[1]).toMatch(/^It fails on your changes:[\s\S]*expected: 5/);
    expect(outputs[2]).toMatch(/^The test itself can't run on the project before your changes:/);
    expect(outputs[3]).toContain("nothing.test.mjs doesn't exist there");
    expect(outputs[4]).toContain("is a file of the project");
    await expect(readFile(join(root, "try.test.mjs"), "utf8")).rejects.toThrow("ENOENT");
  });

  it("isn't offered where LarkCode can't run one test file, or without a lean start", async () => {
    const { root, store } = await testableProject();
    await store.writeConfig({ ...(await store.readConfig()), checks: { test: ["make", "test"] } });
    const { chunker } = await deliver(root, [uses(write(SUM, SUM_V1), call("finish"))]);
    expect(chunker.requests[0]?.tools?.map((tool) => tool.name)).not.toContain("run_test");
    expect(chunker.requests[0]?.system).not.toContain("run_test");
  });
});
