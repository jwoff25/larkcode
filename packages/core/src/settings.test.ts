import { type ProjectSettings, projectSettings } from "@stepwise/schema";
import { describe, expect, it } from "vitest";
import { StepwiseError } from "./errors.js";
import { initHarness } from "./init.js";
import { saveLayout } from "./layout.js";
import { describeSettingsChanges, saveSettings } from "./settings.js";
import { HarnessStore } from "./store.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const PLANNER = { provider: "anthropic", model: "claude-sonnet-4-5" } as const;

async function setUpProject(): Promise<{ root: string; store: HarnessStore }> {
  const root = await makeRepoWithCommit(await tempDir());
  await initHarness(root, { mode: "learn" });
  return { root, store: new HarnessStore(root) };
}

describe("saveSettings", () => {
  it("writes the settings to config.json and keeps mode, checks and layout", async () => {
    const { root, store } = await setUpProject();
    await saveLayout(root, { preset: "minimal" });
    const before = await store.readConfig();
    await store.writeConfig({ ...before, checks: { build: ["npm", "run", "build"] } });
    const settings: ProjectSettings = {
      depth: "brief",
      quiz: { mode: "off", passThreshold: 0.6 },
      manualTests: { mode: "gated" },
      budget: { targetMin: 20, targetMax: 40, boilerplateMax: 100 },
      models: { planner: PLANNER, explainer: { provider: "ollama", model: "qwen3", maxContext: 32000 } },
    };

    const result = await saveSettings(root, settings);

    expect(await store.readConfig()).toEqual({
      ...before,
      ...settings,
      checks: { build: ["npm", "run", "build"] },
      layout: { preset: "minimal" },
    });
    expect(result.settings).toEqual(settings);
    expect(result.changes).toEqual([
      "Explanation depth: teach → brief",
      "Quiz: gated → off",
      "Quiz pass mark: 80% → 60%",
      "Manual tests: off → gated",
      "Chunk size: 30–50 lines (boilerplate 150) → 20–40 lines (boilerplate 100)",
      "Planner model: not set → anthropic claude-sonnet-4-5",
      "Explainer model: not set → ollama qwen3 (context 32000)",
    ]);
  });

  it("reports no changes, and leaves the file alone, when the settings are the same", async () => {
    const { root, store } = await setUpProject();
    const before = await store.readText("config.json");
    const result = await saveSettings(root, projectSettings(await store.readConfig()));
    expect(result.changes).toEqual([]);
    expect(await store.readText("config.json")).toBe(before);
  });

  it("refuses invalid settings and leaves config.json as it was", async () => {
    const { root, store } = await setUpProject();
    const before = await store.readConfig();
    const settings = {
      ...projectSettings(before),
      budget: { targetMin: 80, targetMax: 40, boilerplateMax: 100 },
    };

    await expect(saveSettings(root, settings)).rejects.toThrow(/budget: targetMin must not exceed targetMax/);
    expect(await store.readConfig()).toEqual(before);
  });

  it("refuses an OpenAI-compatible model without a base URL", async () => {
    const { root, store } = await setUpProject();
    const settings = projectSettings(await store.readConfig());
    // An RPC client could send this even though the type forbids it.
    const invalid = JSON.parse(
      JSON.stringify({ ...settings, models: { chunker: { provider: "openai-compatible", model: "m" } } }),
    );
    await expect(saveSettings(root, invalid)).rejects.toThrow(StepwiseError);
  });

  it("refuses a folder without .harness/", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const settings: ProjectSettings = {
      depth: "teach",
      quiz: { mode: "optional", passThreshold: 0.8 },
      manualTests: { mode: "off" },
      budget: { targetMin: 30, targetMax: 70, boilerplateMax: 150 },
      models: {},
    };
    await expect(saveSettings(root, settings)).rejects.toThrow(/No \.harness\//);
  });
});

describe("describeSettingsChanges", () => {
  const base: ProjectSettings = {
    depth: "teach",
    quiz: { mode: "optional", passThreshold: 0.8 },
    manualTests: { mode: "off" },
    budget: { targetMin: 30, targetMax: 70, boilerplateMax: 150 },
    models: { planner: PLANNER },
  };

  it("names a model's changed options and a removed model", () => {
    const after: ProjectSettings = {
      ...base,
      models: { chunker: { ...PLANNER, apiKeyEnv: "WORK_KEY" } },
    };
    expect(describeSettingsChanges({ ...base, models: { ...base.models, chunker: PLANNER } }, after)).toEqual([
      "Planner model: anthropic claude-sonnet-4-5 → not set",
      "Chunker model: anthropic claude-sonnet-4-5 → anthropic claude-sonnet-4-5 (key WORK_KEY)",
    ]);
  });
});
