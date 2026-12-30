import { writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import type { TextResponse, ToolCall } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk } from "@larkcode/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chunkGeneratePrompt } from "./chunk-generate.js";
import { ChunkLoop } from "./chunk-loop.js";
import { GitHelper } from "./git.js";
import { LoopSpending } from "./loop-spending.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const LONG = Array.from({ length: 60 }, (_, i) => `export const line${i} = ${i};`).join("\n");
const PROJECT = [
  { path: "src/own.ts", content: "const a = 1;\nconst b = 2;\n" },
  { path: "src/long.ts", content: LONG },
  { path: "src/engine.ts", content: "run();\n" },
  { path: "src/messy.rs", content: "fn  b() {}\n" },
  { path: "tailwind.config.ts", content: "export default {};\n" },
];
const chunk: PlanChunk = {
  id: "001",
  title: "Change it",
  intent: "Change it.",
  files: ["src/own.ts", "src/long.ts", "src/gone.ts", "src/gone.rs", "src/messy.rs"],
  estLines: 4,
  dependsOn: [],
  verify: "build",
  status: "pending",
  attempts: [],
  boilerplate: false,
};

let calls = 0;
const call = (name: string, input: unknown = {}): ToolCall => ({ id: `call-${++calls}`, name, input });
const uses = (...toolCalls: ToolCall[]): Partial<TextResponse> => ({ toolCalls, finishReason: "tool-calls" });

/** Runs a chunk's loop on `PROJECT` with `replies`, and returns its outcome and what each tool said. */
async function run(...replies: Partial<TextResponse>[]) {
  const root = await makeRepoWithCommit(await tempDir());
  const helper = new GitHelper(root);
  const baseSha = await helper.commitFiles({ base: git(root, "rev-parse", "HEAD"), files: PROJECT, message: "base" });
  const { provider, requests } = scriptedProvider(replies, { toolCalls: true, maxContext: 200_000 });
  const prompt = chunkGeneratePrompt(
    chunk,
    PROJECT.map((file) => file.path),
  );
  const input = {
    spec: "",
    lld: "",
    conventions: "",
    chunk,
    position: { index: 1, total: 1 },
    laterChunks: [],
    project: "",
    files: [],
    checks: undefined,
    budget: { targetMin: 10, targetMax: 60, boilerplateMax: 200 },
  } as unknown as ConstructorParameters<typeof ChunkLoop<Parameters<typeof prompt.render>[0], never>>[1];
  const loop = new ChunkLoop(prompt, input, {
    provider,
    git: helper,
    baseSha,
    worktree: {
      run: () => Promise.reject(new Error("no checks here")),
      runCommandAt: () => Promise.reject(new Error("no commands here")),
      commandFor: () => undefined,
    },
    spending: new LoopSpending(provider),
    latestVersion: async (_registry, name) => (name === "next" ? "16.5.3" : undefined),
    onChecking: () => {},
  });
  const outcome = await loop.work();
  const said = requests.slice(1).flatMap((request) => request.messages.at(-1)?.toolResults ?? []);
  return { outcome, said };
}

afterEach(() => vi.unstubAllEnvs());

describe("a chunk loop's tools", () => {
  it.runIf(process.platform !== "win32")("formats Rust files, but not one that wasn't formatted before", async () => {
    // Stands in for rustfmt: formatted code has no double spaces.
    const bin = await tempDir();
    const script = `#!${process.execPath}
let text = "";
process.stdin.on("data", (part) => (text += part));
process.stdin.on("end", () => process.stdout.write(text.replace(/ +/g, " ")));
`;
    await writeFile(join(bin, "rustfmt"), script, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    const { outcome } = await run(
      uses(
        call("write_file", { path: "src/gone.rs", content: "fn  a() {}\n" }),
        call("edit_file", { path: "src/messy.rs", edits: [{ find: "b()", replace: "c()" }] }),
      ),
      uses(call("finish")),
    );
    expect(outcome).toMatchObject({
      value: {
        files: [
          { path: "src/gone.rs", content: "fn a() {}\n" },
          { path: "src/messy.rs", content: "fn  c() {}\n" },
        ],
      },
    });
  });

  it("makes the edits that fit and asks only for the others", async () => {
    const edits = [
      { find: "a = 1", replace: "a = 10" },
      { find: "b  = 2", replace: "b = 20" },
    ];
    const { outcome, said } = await run(
      uses(call("edit_file", { path: "src/own.ts", edits })),
      uses(call("edit_file", { path: "src/own.ts", edits: [{ find: "b = 2", replace: "b = 20" }] }), call("finish")),
    );
    expect(said[0]).toMatchObject({
      isError: true,
      output: expect.stringMatching(/^1 of 2 edits are made; edit 2's find text isn't in the file/),
    });
    expect(outcome).toMatchObject({ value: { files: [{ content: "const a = 10;\nconst b = 20;\n" }] } });
  });

  it("deletes the chunk's files, config and what it made itself, and nothing else", async () => {
    const { outcome, said } = await run(
      uses(
        call("delete_file", { path: "tailwind.config.ts" }),
        call("delete_file", { path: "src/own.ts" }),
        call("write_file", { path: "src/gone.ts", content: "x\n" }),
        call("delete_file", { path: "src/gone.ts" }),
      ),
      uses(call("delete_file", { path: "src/engine.ts" }), call("delete_file", { path: "src/gone.ts" })),
      uses(call("read_file", { path: "src/own.ts" }), call("list_files", { path: "src" }), call("finish")),
    );
    expect(said.map((result) => result.output)).toEqual([
      expect.stringContaining("tailwind.config.ts is deleted"),
      expect.stringContaining("src/own.ts is deleted"),
      expect.stringContaining("Done: src/gone.ts"),
      expect.stringContaining("src/gone.ts is deleted"),
      "src/engine.ts isn't one of this chunk's files, so it can't be deleted here",
      "src/gone.ts doesn't exist.",
    ]);
    expect(outcome).toEqual({ ok: true, value: { files: [], deleted: ["tailwind.config.ts", "src/own.ts"] } });
  });

  it("keeps changes to other files small, and says once that they aren't the chunk's", async () => {
    const edit = (find: string, replace: string) =>
      call("edit_file", { path: "src/engine.ts", edits: [{ find, replace }] });
    const { said } = await run(
      uses(call("write_file", { path: "src/engine.ts", content: "all new\n" })),
      uses(edit("run()", "run(own)"), edit("run(own)", "run(own, 1)")),
      uses(call("finish")),
    );
    expect(said[0]?.output).toContain("change only the lines it needs, with edit_file");
    expect(said[1]?.output).toContain("src/engine.ts isn't one of the chunk's files. Keep only what");
    expect(said[2]?.output).not.toContain("isn't one of");
  });

  it("points out a long file written again for a small change", async () => {
    const { said } = await run(
      uses(
        call("write_file", { path: "src/long.ts", content: LONG.replace("= 7;", "= 70;") }),
        call("write_file", { path: "src/own.ts", content: "const a = 1;\nconst b = 3;\n" }),
      ),
      uses(call("finish")),
    );
    expect(said[0]?.output).toContain("Next time send only what changes");
    expect(said[1]?.output).toBe("Done: src/own.ts now has 3 lines.");
  });

  it("says at once, and once, when a package it adds is an old release", async () => {
    const manifest = (extra: string) =>
      call("write_file", { path: "package.json", content: `{ "dependencies": { "next": "^15.1.0"${extra} } }` });
    const { said } = await run(uses(manifest("")), uses(manifest(', "zod": "^4.0.0"')), uses(call("finish")));
    expect(said[0]?.output).toContain("next ^15.1.0 (newest 16.5.3)");
    expect(said[1]?.output).toBe("Done: package.json now has 1 lines.");
  });
});
