import { type ProjectSettings, projectSettings } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { LarkCodeError } from "./errors.js";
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
  it("writes the settings to config.json, including mode and checks, and keeps the layout", async () => {
    const { root, store } = await setUpProject();
    await saveLayout(root, { preset: "minimal" });
    const before = await store.readConfig();
    await store.writeConfig({ ...before, checks: { build: ["npm", "run", "build"] } });
    const settings: ProjectSettings = {
      mode: "custom",
      depth: "brief",
      quiz: { mode: "off", passThreshold: 0.6 },
      manualTests: { mode: "gated" },
      budget: { targetMin: 20, targetMax: 40, boilerplateMax: 100 },
      models: { planner: PLANNER, explainer: { provider: "ollama", model: "qwen3", maxContext: 32000 } },
      checks: { build: ["npm", "run", "build all"], test: ["npm", "test"], timeoutMs: 90_000 },
    };

    const result = await saveSettings(root, settings);

    expect(await store.readConfig()).toEqual({ ...before, ...settings, layout: { preset: "minimal" } });
    expect(result.settings).toEqual(settings);
    expect(result.changes).toEqual([
      "Mode: learn → custom",
      "Explanation depth: teach → brief",
      "Quiz: gated → off",
      "Quiz pass mark: 80% → 60%",
      "Manual tests: off → gated",
      "Chunk size: 100–200 lines (boilerplate 300) → 20–40 lines (boilerplate 100)",
      "Planner model: not set → anthropic claude-sonnet-4-5",
      "Explainer model: not set → ollama qwen3 (context 32000)",
      'Build command: npm run build → npm run "build all"',
      "Test command: not set → npm test",
      "Check time limit: default → 90s",
    ]);
  });

  it("saves only what was edited since `base`, keeping what a running step wrote meanwhile", async () => {
    const { root, store } = await setUpProject();
    const chunker = { provider: "qwen", model: "qwen3.8-max", thinking: false } as const;
    const start = { ...(await store.readConfig()), models: { planner: PLANNER, chunker } };
    await store.writeConfig(start);
    const base = projectSettings(start);
    // The planner finishes the HLD while the dialog is open.
    await store.writeConfig({ ...start, checks: { test: ["npm", "test"] } });

    const explainer = { provider: "anthropic", model: "claude-sonnet-5-6" } as const;
    const edited = { ...base, models: { chunker, explainer } };
    const result = await saveSettings(root, edited, base);

    expect(await store.readConfig()).toEqual({
      ...start,
      models: { chunker, explainer },
      checks: { test: ["npm", "test"] },
    });
    expect(result.changes).toEqual([
      "Planner model: anthropic claude-sonnet-4-5 → not set",
      "Explainer model: not set → anthropic claude-sonnet-5-6",
    ]);
  });

  it("removes the checks when the settings have none", async () => {
    const { root, store } = await setUpProject();
    const before = await store.readConfig();
    await store.writeConfig({ ...before, checks: { test: ["npm", "test"] } });

    const result = await saveSettings(root, projectSettings(before));

    expect(await store.readConfig()).toEqual(before);
    expect(result.changes).toEqual(["Test command: npm test → not set"]);
  });

  it("turns the built-in skills off and on again, writing them down only while off", async () => {
    const { root, store } = await setUpProject();
    const before = await store.readConfig();

    const off = await saveSettings(root, { ...projectSettings(before), skills: { builtin: false } });
    const offConfig = await store.readConfig();
    const on = await saveSettings(root, { ...projectSettings(offConfig), skills: { builtin: true } });

    expect(off.changes).toEqual(["Built-in skills: on → off"]);
    expect(offConfig.skills).toEqual({ builtin: false });
    expect(on.changes).toEqual(["Built-in skills: off → on"]);
    expect(await store.readConfig()).toEqual(before);
  });

  it("turns the design review off and sets a preview, naming both changes", async () => {
    const { root, store } = await setUpProject();
    const before = await store.readConfig();
    const preview = { command: ["npx", "vite", "--port", "{port}"], url: "http://localhost:{port}/" };

    const result = await saveSettings(root, {
      ...projectSettings(before),
      checks: { ...before.checks, preview },
      design: { review: false },
    });

    expect(result.changes).toEqual([
      "Preview: not set → npx vite --port {port}, then http://localhost:{port}/",
      "Design review: on → off",
    ]);
    expect((await store.readConfig()).design).toEqual({ review: false });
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
    await expect(saveSettings(root, invalid)).rejects.toThrow(LarkCodeError);
  });

  it("refuses a folder without .harness/", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const settings: ProjectSettings = {
      mode: "learn",
      depth: "teach",
      quiz: { mode: "optional", passThreshold: 0.8 },
      manualTests: { mode: "off" },
      budget: { targetMin: 30, targetMax: 70, boilerplateMax: 150 },
      models: {},
    };
    await expect(saveSettings(root, settings)).rejects.toThrow(/LarkCode isn't set up in/);
  });
});

describe("describeSettingsChanges", () => {
  const base: ProjectSettings = {
    mode: "learn",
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
