import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { CHECKPOINT_REF_PREFIX } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import type { DeliveryEvent } from "./chunk-writer.js";
import { LarkCodeError } from "./errors.js";
import { approve } from "./session.js";
import {
  ANSWER_KEY_FILES,
  deliveringProject,
  deliveryModels,
  EXPLANATIONS,
  explanationReply,
  MAIN,
  presentChunk,
  reconcileModels,
  SUM_FINAL,
  SUM_V1,
  styleReply,
} from "./test-fixtures.js";
import { git, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-secret" };

const readProjectFile = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");

describe("nextChunk and approve: the approval loop", () => {
  it("delivers every chunk from the answer key, explained and checkpointed, until the project is the answer key", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const headBefore = git(root, "rev-parse", "HEAD");
    const { explainer, chunker, providerFor } = deliveryModels(EXPLANATIONS);
    const events: DeliveryEvent[] = [];

    const first = await presentChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });

    expect(first).toMatchObject({ position: 1, total: 3, isNew: true, planChunk: { id: "001" } });
    expect(first.chunk).toMatchObject({
      id: "001",
      source: "answer-key",
      summary: "Adds code to src/sum.mjs.",
      next: { title: "Chunk 002", summary: "More code.", connectsVia: "the exports" },
      verify: "node test.mjs",
    });
    expect(first.chunk.changes).toEqual([
      {
        file: "src/sum.mjs",
        patch: expect.stringMatching(/^diff --git a\/src\/sum\.mjs b\/src\/sum\.mjs\n.*\+export const sum/s),
      },
    ]);
    expect(events.map((e) => e.type)).toEqual(["chunk-preparing", "chunk-explaining"]);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await store.readChunk("001")).toEqual(first.chunk);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["presented", "pending", "pending"]);
    // The explainer sees the file with line numbers, at the configured depth (learn mode teaches).
    expect(explainer.requests[0]?.messages[0]?.content).toContain("src/sum.mjs after the chunk:\n1 | export const sum");
    expect(explainer.requests[0]?.messages[0]?.content).toContain("Depth: teach.");

    const firstApproval = await approve(root);
    expect(firstApproval).toMatchObject({
      approved: "chunk",
      chunkId: "001",
      hasEdits: false,
      nextChunk: { id: "002" },
      checkpoint: { ref: `${CHECKPOINT_REF_PREFIX}chunk-001` },
    });
    if (firstApproval.approved !== "chunk") return;
    expect(git(root, "show", `${firstApproval.checkpoint.sha}:src/sum.mjs`)).toBe(SUM_V1.trimEnd());
    expect(await store.readCursor()).toEqual({
      phase: "GENERATE_CHUNK",
      chunkId: "002",
      approvedSha: firstApproval.checkpoint.sha,
      attempt: 0,
    });

    expect((await presentChunk(root, { providerFor, env })).chunk.changes.map((c) => c.file)).toEqual(["src/main.mjs"]);
    await approve(root);
    const last = await presentChunk(root, { providerFor, env });
    expect(last.chunk.changes.map((c) => c.file)).toEqual(["src/sum.mjs", "test.mjs"]);
    expect(last.chunk.next).toBeNull();
    const lastApproval = await approve(root);

    expect(lastApproval).toMatchObject({ approved: "chunk", chunkId: "003", nextChunk: undefined });
    expect(await store.readCursor()).toMatchObject({ phase: "DONE", chunkId: null });
    expect((await store.readPlan()).chunks.map((c) => c.status)).toEqual(["approved", "approved", "approved"]);
    for (const [path, content] of Object.entries(ANSWER_KEY_FILES)) {
      expect(await readProjectFile(root, path)).toBe(content);
    }
    expect(chunker.requests).toEqual([]);
    // Each approved chunk is its own commit on the user's branch, titled after the chunk, without LarkCode's state.
    expect(
      git(root, "log", "--format=%s|%(trailers:key=LarkCode-Chunk,valueonly,separator=)", `${headBefore}..HEAD`),
    ).toBe(["Chunk 003|003", "Chunk 002|002", "Chunk 001|001"].join("\n"));
    expect(git(root, "show", "--format=", "--name-only", "HEAD~2")).toBe("src/sum.mjs");
    expect(lastApproval).toMatchObject({ commit: { outcome: "committed", files: ["src/sum.mjs", "test.mjs"] } });
    expect(git(root, "status", "--porcelain", "--", "src", "test.mjs")).toBe("");
    const transitions = (await store.readLog()).flatMap((e) => (e.type === "transition" ? [`${e.from}>${e.to}`] : []));
    expect(transitions.slice(-4)).toEqual([
      "AWAIT_DECISION>GENERATE_CHUNK",
      "GENERATE_CHUNK>PRESENT",
      "PRESENT>AWAIT_DECISION",
      "AWAIT_DECISION>DONE",
    ]);
  });

  it("still approves a chunk while git is mid-merge, but leaves the commit out with a warning", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    const head = git(root, "rev-parse", "HEAD");
    await writeFile(join(root, ".git", "MERGE_HEAD"), `${head}\n`);

    const approval = await approve(root);

    expect(approval).toMatchObject({
      approved: "chunk",
      commit: { outcome: "skipped" },
      commitWarning: `Didn't commit "Chunk 001" to your branch: git is in the middle of a merge.`,
    });
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
  });

  // debate-dot-net had no .gitignore, and the user ran npm install on the chunk: the approval reviewed every installed
  // file as an edit, and on macOS failed with "spawn EBADF". The fixture's .gitignore lists node_modules, so this
  // installs Python packages, which it doesn't list.
  it("approves without a review when only installed packages and caches appeared that no .gitignore lists", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    const site = join(root, "env", "lib", "python3.12", "site-packages");
    await mkdir(site, { recursive: true });
    await writeFile(join(root, "env", "pyvenv.cfg"), "home = /usr/bin\n");
    for (let i = 0; i < 50; i++) await writeFile(join(site, `pkg_${i}.py`), `VALUE = ${i}\n`);
    await mkdir(join(root, "src", "__pycache__"), { recursive: true });
    await writeFile(join(root, "src", "__pycache__", "sum.cpython-312.pyc"), "compiled");

    const approval = await approve(root);

    if (approval.approved !== "chunk") throw new Error(`expected a chunk approval, got ${approval.approved}`);
    expect(approval.hasEdits).toBe(false);
    const files = git(root, "ls-tree", "-r", "--name-only", approval.checkpoint.sha);
    expect(files).not.toMatch(/^env\/|__pycache__/m);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
  });

  it("tells the explainer a chunk is the last one when every later chunk will be skipped", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const plan = await store.readPlan();
    await store.writePlan({ chunks: plan.chunks.map((c) => (c.id === "003" ? { ...c, status: "skipped" } : c)) });
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    await approve(root);
    const { explainer, providerFor } = deliveryModels([explanationReply("src/main.mjs", 2, false)]);

    const second = await presentChunk(root, { providerFor, env });

    expect(explainer.requests[0]?.messages[0]?.content).toContain("This is the last chunk.");
    expect(second.chunk.next).toBeNull();
  });

  it("shows the waiting chunk again without calling a model", async () => {
    const { root } = await deliveringProject(await tempDir());
    const first = await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });

    const again = await presentChunk(root, { ...deliveryModels([]), env });

    expect(again).toEqual({ ...first, isNew: false });
  });

  it("rewrites a chunk to fit the user's edits, build-checks the rewrite and keeps their edits", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    const edited = `// Adds two numbers.\n${SUM_V1}`;
    await writeFile(join(root, "src", "sum.mjs"), edited);

    const approval = await approve(root, reconcileModels([styleReply()]));
    expect(approval).toMatchObject({ approved: "chunk", hasEdits: true });

    const broken = { files: [{ path: "src/main.mjs", content: 'import { nope } from "./nope.mjs";\n' }] };
    const fixed = { files: [{ path: "src/main.mjs", content: MAIN }] };
    const { chunker, providerFor } = deliveryModels([EXPLANATIONS[1] ?? ""], [broken, fixed]);
    const events: DeliveryEvent[] = [];
    const second = await presentChunk(root, { providerFor, env, onProgress: (e) => events.push(e) });

    expect(second.chunk.source).toBe("regenerated");
    expect(events.map((e) => e.type)).toEqual([
      "chunk-preparing",
      "chunk-rewriting",
      "chunk-building",
      "chunk-rewrite-failed",
      "chunk-rewriting",
      "chunk-building",
      "chunk-explaining",
    ]);
    const prompt = chunker.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("+// Adds two numbers.");
    expect(prompt).toContain('Planned after this chunk:\n<file path="src/main.mjs">');
    expect(chunker.requests[1]?.messages.at(-1)?.content).toMatch(/After this chunk the project doesn't build\./);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(edited);
    expect(await readProjectFile(root, "src/main.mjs")).toBe(MAIN);
  });

  it("finishes an interrupted presentation without calling a model", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    await rm(join(root, "src", "sum.mjs"));
    await store.writeCursor({ ...(await store.readCursor()), phase: "PRESENT" });

    const resumed = await presentChunk(root, { ...deliveryModels([]), env });

    expect(resumed.chunk.id).toBe("001");
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
  });

  it("doesn't overwrite a file the user changed while the chunk was being written", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const yours = "export const sum = (a, b) => b + a;\n";
    // An explainer that is slow enough for the user to save a file in the meantime.
    const explainer: ModelProvider = {
      id: "fake:slow",
      capabilities: { maxContext: 1_000_000, structuredOutput: "native" },
      async generateText() {
        await mkdir(join(root, "src"), { recursive: true });
        await writeFile(join(root, "src", "sum.mjs"), yours);
        return { text: explanationReply("src/sum.mjs", 1, true), usage: {}, finishReason: "stop", warnings: [] };
      },
    };

    const error = await presentChunk(root, { providerFor: () => explainer, env }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LarkCodeError);
    expect(String(error)).toMatch(/src\/sum\.mjs changed while "Chunk 001" was being written/);
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(yours);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "001" });
  });

  it("writes a chunk over a file whose line endings git converts (core.autocrlf), without a false conflict", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    git(root, "config", "core.autocrlf", "true");
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    await approve(root);
    // On Windows with autocrlf, git checks text files out with CRLF; it still reads them as the LF it committed.
    await writeFile(join(root, "src", "sum.mjs"), SUM_V1.replaceAll("\n", "\r\n"));
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS.slice(1)), env });
    await approve(root);

    const last = await presentChunk(root, { ...deliveryModels(EXPLANATIONS.slice(2)), env });

    expect(last.chunk).toMatchObject({ id: "003", source: "answer-key" });
    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_FINAL);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "003" });
  });

  it("takes back the files an interrupted run already wrote when another of the chunk's files has changed", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    await approve(root);
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS.slice(1)), env });
    await approve(root);
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS.slice(2)), env });
    // As if the run stopped after writing src/sum.mjs but before test.mjs, and the user then wrote test.mjs.
    await writeFile(join(root, "test.mjs"), "// mine\n");
    await store.writeCursor({ ...(await store.readCursor()), phase: "PRESENT" });

    await expect(presentChunk(root, { ...deliveryModels([]), env })).rejects.toThrow(
      /test\.mjs changed while "Chunk 003" was being written/,
    );

    expect(await readProjectFile(root, "src/sum.mjs")).toBe(SUM_V1);
    expect(await readProjectFile(root, "test.mjs")).toBe("// mine\n");
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "003" });
  });

  it("refuses to run before the plan is approved", async () => {
    const root = await tempDir();
    const { store } = await deliveringProject(root);
    await store.writeCursor({ ...(await store.readCursor()), phase: "PLAN_REVIEW" });

    await expect(presentChunk(root, { ...deliveryModels([]), env })).rejects.toThrow(
      /Can't show the next chunk now: the session is at PLAN_REVIEW\./,
    );
  });
});
