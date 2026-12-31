import { mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { fakeModelServer } from "@larkcode/providers/testing";
import { afterEach, describe, expect, it } from "vitest";
import { type Io, run } from "./cli.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function harness(): Promise<{ io: Io; out: string[]; err: string[] }> {
  const cwd = await mkdtemp(join(tmpdir(), "larkcode-cli-"));
  dirs.push(cwd);
  const out: string[] = [];
  const err: string[] = [];
  return { io: { cwd, env: {}, out: (l) => out.push(l), err: (l) => err.push(l) }, out, err };
}

describe("larkcode CLI", () => {
  it("init sets up the current directory, with its files kept outside it", async () => {
    const { io, out, err } = await harness();
    expect(await run(["init", "--mode", "pro"], io)).toBe(0);
    expect(out[0]).toBe(`Initialized a git repository in ${io.cwd}`);
    expect(out[1]).toBe("Created .gitignore ignoring .env, .env.*, .envrc, node_modules/, .DS_Store, !.env.example");
    expect(out[2]).toBe(`Set LarkCode up in ${io.cwd} (mode: pro)`);
    const store = new HarnessStore(io.cwd);
    const shown = ["~", ...relative(homedir(), store.dir).split(sep)].join("/");
    expect(out[3]).toBe(`Its files are kept outside the project, in ${shown}`);
    expect((await readdir(io.cwd)).sort()).toEqual([".git", ".gitignore"]);
    expect(out[4]).toMatch(/^Initial checkpoint [0-9a-f]{12} at refs\/larkcode\/checkpoints\/init$/);
    expect(err).toEqual([]);
    expect((await new HarnessStore(io.cwd).readConfig()).mode).toBe("pro");
  });

  it("defaults to learn mode", async () => {
    const { io } = await harness();
    expect(await run(["init"], io)).toBe(0);
    expect((await new HarnessStore(io.cwd).readConfig()).mode).toBe("learn");
  });

  it("init accepts a target path relative to the cwd", async () => {
    const { io, out } = await harness();
    expect(await run(["init", "sub/project"], io)).toBe(0);
    expect(out).toContain(`Set LarkCode up in ${join(io.cwd, "sub", "project")} (mode: learn)`);
    expect(await new HarnessStore(join(io.cwd, "sub/project")).exists()).toBe(true);
  });

  it("prints a clean error when the project is set up already, then --force works", async () => {
    const { io, err } = await harness();
    await run(["init"], io);
    expect(await run(["init"], io)).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(/^larkcode: LarkCode is already set up in .*\. Use --force to start over\.$/);
    expect(await run(["init", "--force"], io)).toBe(0);
  });

  it.each([
    [["init", "--mode", "yolo"], /--mode must be one of learn, pro, custom/],
    [["init", "--nope"], /^larkcode: Unknown option '--nope'/],
    [["init", "a", "b"], /init takes at most one path/],
  ])("rejects %j without creating anything", async (argv, message) => {
    const { io, err } = await harness();
    expect(await run(argv, io)).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(message);
    expect(await new HarnessStore(io.cwd).exists()).toBe(false);
  });

  it("prints help with the product name, exiting 0 when asked and 1 with no command", async () => {
    const { io, out } = await harness();
    expect(await run(["--help"], io)).toBe(0);
    expect(await run([], io)).toBe(1);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^LarkCode: .*\n\nUsage: larkcode <command>/);
    expect(out[1]).toBe(out[0]);
  });

  it("prints the version and rejects unknown commands", async () => {
    const { io, out, err } = await harness();
    expect(await run(["--version"], io, "1.2.3")).toBe(0);
    expect(out).toEqual(["1.2.3"]);
    expect(await run(["frobnicate"], io)).toBe(1);
    expect(err[0]).toMatch(/^Unknown command: frobnicate/);
  });
});

const validPlan = JSON.stringify({
  steps: [
    { title: "Add reverseWords", intent: "Split, reverse and join.", kind: "code", estLines: 12 },
    { title: "Test it", intent: "Cover edge cases.", kind: "test", estLines: 20 },
  ],
});

describe("larkcode check-models", () => {
  it("checks every configured model and reports each role that uses it", async () => {
    const { io, out, err } = await harness();
    await run(["init"], io);
    const store = new HarnessStore(io.cwd);
    const config = await store.readConfig();
    await store.writeConfig({
      ...config,
      models: {
        planner: { provider: "anthropic", model: "claude-sonnet-4-5" },
        chunker: { provider: "anthropic", model: "claude-sonnet-4-5" },
        explainer: { provider: "openai-compatible", model: "llama3", baseUrl: "http://localhost:11434/v1" },
      },
    });
    const server = fakeModelServer(() => validPlan);
    out.length = 0;

    const code = await run(["check-models"], { ...io, env: { ANTHROPIC_API_KEY: "sk-ant-test" }, fetch: server.fetch });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toEqual([
      "Checking 2 models with a sample planner prompt...",
      "pass anthropic:claude-sonnet-4-5 (planner, chunker): valid output on attempt 1 (2 steps, 11 tokens in / 7 out)",
      "pass openai-compatible:llama3 (explainer): valid output on attempt 1 (2 steps, 13 tokens in / 5 out)",
    ]);
  });

  it("checks a single model from flags and exits 1 when it fails", async () => {
    const { io, out, err } = await harness();
    const server = fakeModelServer(() => "I'd rather not.");

    const code = await run(
      ["check-models", "--provider", "openai-compatible", "--model", "llama3", "--base-url", "http://localhost:1/v1"],
      { ...io, fetch: server.fetch },
    );

    expect(code).toBe(1);
    expect(out[0]).toBe("Checking 1 model with a sample planner prompt...");
    expect(out[1]).toMatch(/^FAIL openai-compatible:llama3: The planner model failed\. .*after 3 attempt\(s\)/);
    expect(err).toEqual(["1 of 1 model failed the check."]);
    expect(server.requests).toHaveLength(3);
  });

  it("names the missing key variable without calling the API", async () => {
    const { io, out } = await harness();
    const server = fakeModelServer(() => validPlan);

    expect(await run(["check-models", "--provider", "anthropic", "--model", "x"], { ...io, fetch: server.fetch })).toBe(
      1,
    );

    expect(out[1]).toMatch(/^FAIL anthropic:x: anthropic needs an API key, but ANTHROPIC_API_KEY is not set/);
    expect(server.requests).toEqual([]);
  });

  it.each([
    [[], /LarkCode isn't set up in .*\. Run "larkcode init" first/],
    [["--provider", "anthropic"], /--provider and --model are both required/],
    [["--provider", "acme", "--model", "x"], /Invalid model flags:/],
    [["--provider", "openai-compatible", "--model", "x"], /Invalid model flags:[\s\S]*baseUrl/],
    [["a", "b"], /check-models takes at most one path/],
    [["some/dir", "--provider", "anthropic", "--model", "x"], /either a path or --provider and --model, not both/],
  ])("rejects check-models %j with a clean error", async (args, message) => {
    const { io, err } = await harness();
    expect(await run(["check-models", ...args], io)).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(message);
  });

  it("says how to add a model when none is configured", async () => {
    const { io, err } = await harness();
    await run(["init"], io);
    expect(await run(["check-models"], io)).toBe(1);
    expect(err[0]).toMatch(/No models are set in .*config\.json\. Add one under "models"/);
  });
});
