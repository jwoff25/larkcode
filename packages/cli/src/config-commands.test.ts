import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "@larkcode/core";
import { defaultConfig, projectSettings } from "@larkcode/schema";
import { afterEach, describe, expect, it } from "vitest";
import { type Io, run } from "./cli.js";
import { applySetting, settingLines } from "./config-settings.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-config-"));
  dirs.push(dir);
  return dir;
}

/** A project set up in learn mode with no models, and the lines the CLI printed. */
async function project() {
  const cwd = await tempDir();
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    cwd,
    env: { PATH: process.env.PATH, LARKCODE_CONFIG_DIR: await tempDir() },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  };
  expect(await run(["init", "--mode", "learn"], io)).toBe(0);
  out.length = 0;
  return { io, out, err, config: () => new HarnessStore(cwd).readConfig() };
}

describe("larkcode config", () => {
  it("sets the project's conversation language, which follows LarkCode's until then", async () => {
    const { io, out, config } = await project();
    expect(await run(["config"], io)).toBe(0);
    expect(out.join("\n")).toMatch(/^ *language +same as LarkCode$/m);

    expect(await run(["config", "set", "language", "ja"], io)).toBe(0);
    expect((await config()).language).toBe("ja");
    expect(await run(["config", "unset", "language"], io)).toBe(0);
    expect((await config()).language).toBeUndefined();
    expect(await run(["config", "set", "language", "xx"], io)).toBe(1);
  });

  it("shows every setting", async () => {
    const { io, out } = await project();
    expect(await run(["config"], io)).toBe(0);
    const shown = out.map((line) => line.replace(/\s+/g, " "));
    expect(shown).toContain("mode learn");
    expect(shown).toContain("quiz.passThreshold 0.8 (80%)");
    expect(shown).toContain("models.planner not set");
    expect(shown).toContain("checks.build not set");
    expect(shown).toContain("checks.timeoutMs default");
    expect(shown).toContain("skills.builtin on");
    expect(out.at(-1)).toMatch(/Change one with "larkcode config set <key> <value>"/);
  });

  it("sets several settings at once and says what changed", async () => {
    const { io, out, config } = await project();
    const argv = ["config", "set", "depth", "brief", "quiz.passThreshold", "60%", "checks.build", "npm run build"];
    expect(await run(argv, io)).toBe(0);
    expect(out).toEqual([
      "Explanation depth: teach → brief",
      "Quiz pass mark: 80% → 60%",
      "Build command: not set → npm run build",
    ]);
    expect(await config()).toMatchObject({
      depth: "brief",
      quiz: { passThreshold: 0.6 },
      checks: { build: ["npm", "run", "build"] },
    });

    out.length = 0;
    expect(await run(["config", "set", "depth", "brief"], io)).toBe(0);
    expect(out).toEqual(["Nothing changed."]);
  });

  it("sets an OpenAI-compatible model with its base URL for every role, then one option for one role", async () => {
    const { io, config } = await project();
    const argv = [
      "config",
      "set",
      "models.all",
      "openai-compatible:qwen3",
      "models.all.baseUrl",
      "http://localhost:1234/v1",
    ];
    expect(await run(argv, io)).toBe(0);
    expect((await config()).models.quizmaster).toEqual({
      provider: "openai-compatible",
      model: "qwen3",
      baseUrl: "http://localhost:1234/v1",
    });

    expect(await run(["config", "set", "models.planner.maxOutputTokens", "32000"], io)).toBe(0);
    expect((await config()).models.planner?.maxOutputTokens).toBe(32000);
    expect((await config()).models.chunker?.maxOutputTokens).toBeUndefined();

    expect(await run(["config", "unset", "models.planner"], io)).toBe(0);
    expect((await config()).models.planner).toBeUndefined();
    expect((await config()).models.chunker?.model).toBe("qwen3");
  });

  it("applies a mode's preset when the mode is set", async () => {
    const { io, out, config } = await project();
    expect(await run(["config", "set", "mode", "pro"], io)).toBe(0);
    expect(out).toEqual([
      "Mode: learn → pro",
      "Explanation depth: teach → brief",
      "Quiz: gated → off",
      "Chunk size: 100–200 lines (boilerplate 300) → 150–200 lines (boilerplate 300)",
    ]);
    expect((await config()).mode).toBe("pro");
  });

  it("works on a project given by path, and removes checks with unset", async () => {
    const { io, config } = await project();
    expect(await run(["config", "set", "checks.test", "npm test", "."], io)).toBe(0);
    expect((await config()).checks).toEqual({ test: ["npm", "test"] });
    expect(await run(["config", "unset", "checks.test", "."], io)).toBe(0);
    expect((await config()).checks).toBeUndefined();
  });

  it.each([
    [["config", "set", "colour", "blue"], /There is no setting called colour/],
    [["config", "set", "depth"], /takes a key and a value/],
    [["config", "set", "depth", "deep"], /depth takes one of teach, brief, not "deep"/],
    [["config", "set", "budget.targetMin", "0"], /budget.targetMin takes a whole number above 0/],
    [["config", "set", "budget.targetMin", "290"], /targetMin must not exceed targetMax/],
    [["config", "set", "models.planner.model", "x"], /The planner role has no model yet/],
    [["config", "set", "models.writer", "anthropic:x"], /models.writer takes a role name or all/],
    [["config", "set", "models.planner", "claude"], /takes provider:model/],
    [
      ["config", "set", "models.planner", "openai-compatible:m"],
      /needs its server.s base URL; set both in one command/,
    ],
    [
      ["config", "set", "models.planner", "openai:m", "models.planner.baseUrl", "not a url"],
      /Not saved. models.planner.baseUrl: Invalid URL/,
    ],
    [["config", "set", "checks.build", 'npm "run'], /double quote isn't closed/],
    [["config", "unset", "depth"], /depth can't be unset/],
    [["config", "reset", "now"], /Unknown config action: reset/],
  ])("refuses %j and leaves config.json alone", async (argv, message) => {
    const { io, err, config } = await project();
    const before = await config();
    expect(await run(argv, io)).toBe(1);
    expect(err[0]).toMatch(message);
    expect(await config()).toEqual(before);
  });
});

describe("applySetting", () => {
  const settings = projectSettings(defaultConfig("custom"));

  it("reads a pass mark as a fraction or a percentage", () => {
    expect(applySetting(settings, "quiz.passThreshold", "0.75").quiz.passThreshold).toBe(0.75);
    expect(applySetting(settings, "quiz.passThreshold", "75%").quiz.passThreshold).toBe(0.75);
    expect(() => applySetting(settings, "quiz.passThreshold", "120%")).toThrow(/from 0 to 1/);
  });

  it("keeps a model's other fields when its provider or one option changes", () => {
    const withModel = applySetting(settings, "models.explainer", "ollama:qwen3");
    const withKey = applySetting(withModel, "models.explainer.apiKeyEnv", "OLLAMA_PROXY_KEY");
    expect(applySetting(withKey, "models.explainer.provider", "openai").models.explainer).toEqual({
      provider: "openai",
      model: "qwen3",
      apiKeyEnv: "OLLAMA_PROXY_KEY",
    });
    expect(applySetting(withKey, "models.explainer.apiKeyEnv", undefined).models.explainer).toEqual({
      provider: "ollama",
      model: "qwen3",
    });
    expect(() => applySetting(withKey, "models.explainer.apiKeyEnv", "not a name")).toThrow(
      /environment variable name/,
    );
  });

  it("turns the built-in skills off and on, and shows the setting", () => {
    const off = applySetting(settings, "skills.builtin", "off");

    expect(off.skills).toEqual({ builtin: false });
    expect(settingLines(off)).toContainEqual(["skills.builtin", "off"]);
    expect(applySetting(off, "skills.builtin", "on").skills).toEqual({ builtin: true });
    expect(applySetting(off, "skills.builtin", undefined).skills).toEqual({ builtin: true });
    expect(() => applySetting(settings, "skills.builtin", "maybe")).toThrow(/takes on or off, not "maybe"/);
  });

  it("turns step-by-step chunks and the logic review off and on, one at a time", () => {
    const off = applySetting(settings, "chunks.review", "off");

    expect(off.chunks).toMatchObject({ loop: true, review: false });
    expect(settingLines(off)).toContainEqual(["chunks.review", "off"]);
    expect(settingLines(off)).toContainEqual(["chunks.loop", "on"]);
    expect(applySetting(off, "chunks.loop", "off").chunks).toMatchObject({ loop: false, review: false });
    expect(applySetting(off, "chunks.review", undefined).chunks).toEqual({ loop: true, review: true, lean: true });
  });

  it("turns the lean start off, and on again when unset", () => {
    expect(settingLines(settings)).toContainEqual(["chunks.lean", "on"]);
    const off = applySetting(settings, "chunks.lean", "off");
    expect(off.chunks).toEqual({ loop: true, review: true, lean: false });
    expect(settingLines(off)).toContainEqual(["chunks.lean", "off"]);
    expect(applySetting(off, "chunks.lean", undefined).chunks?.lean).toBe(true);
  });

  it("sets how hard a role's model thinks", () => {
    const withModel = applySetting(settings, "models.planner", "anthropic:claude-opus-5-5");
    const high = applySetting(withModel, "models.planner.effort", "high");

    expect(high.models.planner).toMatchObject({ effort: "high" });
    expect(settingLines(high)).toContainEqual(["models.planner.effort", "high"]);
    expect(applySetting(high, "models.planner.effort", undefined).models.planner).not.toHaveProperty("effort");
    expect(() => applySetting(withModel, "models.planner.effort", "huge")).toThrow(/low, medium, high, max/);
  });

  it("turns the design review off and on, and shows the setting", () => {
    const off = applySetting(settings, "design.review", "off");

    expect(off.design).toEqual({ review: false });
    expect(settingLines(off)).toContainEqual(["design.review", "off"]);
    expect(applySetting(off, "design.review", undefined).design).toEqual({ review: true });
  });

  it("sets the command that draws a program's screens", () => {
    const changed = applySetting(settings, "checks.pictures", "cargo run --example pictures");
    expect(changed.checks?.pictures).toEqual(["cargo", "run", "--example", "pictures"]);
    expect(settingLines(changed)).toContainEqual(["checks.pictures", "cargo run --example pictures"]);
  });

  it("sets and unsets the preview's command and page", () => {
    const withCommand = applySetting(settings, "checks.preview.command", "npx vite --port {port}");
    const withPreview = applySetting(withCommand, "checks.preview.url", "http://localhost:{port}/");

    expect(withPreview.checks?.preview).toEqual({
      command: ["npx", "vite", "--port", "{port}"],
      url: "http://localhost:{port}/",
    });
    expect(settingLines(withPreview)).toContainEqual(["checks.preview.command", "npx vite --port {port}"]);
    expect(settingLines(withPreview)).toContainEqual(["checks.preview.url", "http://localhost:{port}/"]);
    const urlOnly = applySetting(withPreview, "checks.preview.command", undefined);
    expect(urlOnly.checks?.preview).toEqual({ url: "http://localhost:{port}/" });
    expect(applySetting(urlOnly, "checks.preview.url", undefined).checks?.preview).toBeUndefined();
  });

  it("round-trips commands through the listing", () => {
    const changed = applySetting(settings, "checks.setup", 'node -e "console.log(1 + 1)"');
    expect(changed.checks).toEqual({ setup: ["node", "-e", "console.log(1 + 1)"] });
    expect(settingLines(changed)).toContainEqual(["checks.setup", 'node -e "console.log(1 + 1)"']);
  });
});
