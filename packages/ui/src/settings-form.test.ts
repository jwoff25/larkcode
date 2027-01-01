import { DEFAULT_SETUP_MODELS } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import {
  haveSameModels,
  modelsForEveryRole,
  parseSettingsForm,
  type SettingsForm,
  toSettingsForm,
  withModePreset,
  withProvider,
} from "./settings-form.js";
import { SETTINGS } from "./test-fixtures.js";

function form(changes: Partial<SettingsForm> = {}): SettingsForm {
  return { ...toSettingsForm(SETTINGS), ...changes };
}

describe("the settings form", () => {
  it("round-trips settings through the form unchanged", () => {
    expect(parseSettingsForm(toSettingsForm(SETTINGS))).toEqual({ ok: true, settings: SETTINGS });
  });

  it("shows the built-in skills as on unless the settings turn them off", () => {
    const { skills: _skills, ...withoutSkills } = SETTINGS;

    expect(toSettingsForm(withoutSkills).builtinSkills).toBe(true);
    expect(toSettingsForm({ ...SETTINGS, skills: { builtin: false } }).builtinSkills).toBe(false);
    expect(parseSettingsForm(form({ builtinSkills: false }))).toMatchObject({
      settings: { skills: { builtin: false } },
    });
  });

  it("shows the pass mark as a percentage and turns it back into a fraction", () => {
    const fields = form({ passPercent: " 65 " });
    expect(toSettingsForm(SETTINGS).passPercent).toBe("80");
    expect(parseSettingsForm(fields)).toMatchObject({ ok: true, settings: { quiz: { passThreshold: 0.65 } } });
  });

  it("drops empty optional model fields and models whose provider is not set", () => {
    const base = form();
    const parsed = parseSettingsForm({
      ...base,
      models: {
        ...base.models,
        planner: { ...base.models.planner, provider: "" },
        chunker: {
          provider: "openai-compatible",
          model: " local-model ",
          baseUrl: "http://localhost:1234/v1",
          apiKeyEnv: "",
          maxContext: "8192",
          maxOutputTokens: " ",
          effort: "",
        },
      },
    });
    expect(parsed).toEqual({
      ok: true,
      settings: {
        ...SETTINGS,
        models: {
          chunker: {
            provider: "openai-compatible",
            model: "local-model",
            baseUrl: "http://localhost:1234/v1",
            maxContext: 8192,
          },
        },
      },
    });
  });

  it("names each field that needs fixing", () => {
    const base = form();
    const parsed = parseSettingsForm({
      ...base,
      passPercent: "120",
      targetMin: "ten",
      boilerplateMax: "0",
      models: {
        ...base.models,
        planner: { ...base.models.planner, model: " " },
        chunker: { ...base.models.planner, provider: "openai-compatible" },
        explainer: { ...base.models.planner, maxContext: "1.5" },
      },
    });
    expect(parsed).toEqual({
      ok: false,
      errors: {
        passPercent: "Enter a percentage from 0 to 100.",
        targetMin: "Enter a whole number above 0.",
        boilerplateMax: "Enter a whole number above 0.",
        "models.planner.model": "Enter the model's name, or set the provider to Not set.",
        "models.chunker.baseUrl": "An OpenAI-compatible server needs its base URL.",
        "models.explainer.maxContext": "Enter a whole number above 0.",
      },
    });
  });

  it("reports the schema's checks against their fields", () => {
    const base = form();
    const parsed = parseSettingsForm({
      ...base,
      targetMin: "60",
      models: {
        ...base.models,
        planner: { ...base.models.planner, baseUrl: "https://user:pw@example.com/v1", apiKeyEnv: "MY-KEY" },
      },
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.budget).toBe("The smallest size can't be above the largest.");
    expect(parsed.errors["models.planner.baseUrl"]).toMatch(/must not contain a username or password/i);
    expect(parsed.errors["models.planner.apiKeyEnv"]).toBe("Must be an environment variable name.");
  });

  it("shows the check commands as command lines and the time limit in seconds, and reads them back", () => {
    const checks = {
      setup: ["npm", "install"],
      build: ["npm", "run", "build all"],
      timeoutMs: 90_000,
      pictures: ["make", "shots"],
    };
    const fields = toSettingsForm({ ...SETTINGS, checks });
    expect(fields.checks).toEqual({
      setup: "npm install",
      build: 'npm run "build all"',
      test: "",
      timeoutSeconds: "90",
      pictures: "make shots",
      previewCommand: "",
      previewUrl: "",
    });
    expect(parseSettingsForm(fields)).toEqual({ ok: true, settings: { ...SETTINGS, checks } });
  });

  it("shows the preview as a command line and a page, and reads them back", () => {
    const preview = { command: ["npx", "vite", "--port", "{port}"], url: "http://localhost:{port}/" };
    const fields = toSettingsForm({ ...SETTINGS, checks: { preview } });
    expect(fields.checks).toMatchObject({
      previewCommand: "npx vite --port {port}",
      previewUrl: "http://localhost:{port}/",
    });
    expect(parseSettingsForm(fields)).toEqual({ ok: true, settings: { ...SETTINGS, checks: { preview } } });
    const page = form({ checks: { ...fields.checks, previewCommand: "", previewUrl: "index.html" } });
    expect(parseSettingsForm(page)).toEqual({
      ok: true,
      settings: { ...SETTINGS, checks: { preview: { url: "index.html" } } },
    });
  });

  it("asks for the page when only a preview command is set", () => {
    const fields = form({ checks: { ...form().checks, previewCommand: "npm run dev" } });
    expect(parseSettingsForm(fields)).toEqual({
      ok: false,
      errors: { "checks.previewUrl": "Enter the address the dev server serves, such as http://localhost:{port}/." },
    });
  });

  it("keeps a model's thinking settings: its effort, and those the dialog doesn't show until its provider changes", () => {
    const planner = { provider: "qwen", model: "qwen3.8-max", effort: "high", thinkingBudget: 9000 } as const;
    const fields = toSettingsForm({ ...SETTINGS, models: { ...SETTINGS.models, planner } });
    expect(fields.models.planner.effort).toBe("high");
    expect(parseSettingsForm(fields)).toMatchObject({ ok: true, settings: { models: { planner } } });

    const moved = withProvider(fields.models.planner, "anthropic");
    const parsed = parseSettingsForm({ ...fields, models: { ...fields.models, planner: moved } });
    expect(parsed.ok && parsed.settings.models.planner).toEqual({
      provider: "anthropic",
      model: moved.model,
      effort: "high",
    });
  });

  it("turns the loop and the logic review off", () => {
    expect(parseSettingsForm(form({ chunkLoop: false }))).toMatchObject({
      settings: { chunks: { loop: false, review: true } },
    });
    expect(parseSettingsForm(form({ chunkReview: false }))).toMatchObject({
      settings: { chunks: { loop: true, review: false } },
    });
  });

  it("turns the design review off", () => {
    expect(parseSettingsForm(form({ designReview: false }))).toEqual({
      ok: true,
      settings: { ...SETTINGS, design: { review: false } },
    });
  });

  it("leaves checks out when every field is empty, and marks bad ones", () => {
    const empty = form({
      checks: {
        setup: " ",
        build: "",
        test: "",
        timeoutSeconds: "",
        pictures: "",
        previewCommand: "",
        previewUrl: " ",
      },
    });
    expect(parseSettingsForm(empty)).toEqual({ ok: true, settings: SETTINGS });
    const bad = form({
      checks: {
        setup: "",
        build: 'npm "run',
        test: "npm test",
        timeoutSeconds: "soon",
        pictures: "",
        previewCommand: "",
        previewUrl: "",
      },
    });
    expect(parseSettingsForm(bad)).toEqual({
      ok: false,
      errors: {
        "checks.build": "A double quote isn't closed.",
        "checks.timeoutSeconds": "Enter a number of seconds above 0.",
      },
    });
  });
});

describe("withModePreset", () => {
  it("fills in a mode's depth, quiz and chunk size, and keeps the rest", () => {
    const fields = form({ passPercent: "65", manualTestMode: "optional" });
    expect(withModePreset(fields, "pro")).toEqual({
      ...fields,
      mode: "pro",
      depth: "brief",
      quizMode: "off",
      targetMin: "150",
      targetMax: "200",
      boilerplateMax: "300",
    });
  });

  it("changes only the mode for custom", () => {
    expect(withModePreset(form(), "custom")).toEqual({ ...form(), mode: "custom" });
  });
});

describe("model helpers", () => {
  const empty = toSettingsForm(SETTINGS).models.chunker;

  it("fills in a provider's default model unless the user typed one", () => {
    const openai = withProvider(empty, "openai");
    expect(openai.model).toBe(DEFAULT_SETUP_MODELS.openai);
    expect(withProvider(openai, "google").model).toBe(DEFAULT_SETUP_MODELS.google);
    expect(withProvider(openai, "openai-compatible").model).toBe("");
    expect(withProvider({ ...openai, model: "gpt-custom" }, "ollama").model).toBe("gpt-custom");
  });

  it("puts every role on one provider's model, its default when none is typed", () => {
    const models = modelsForEveryRole("ollama", " ");
    expect(models.quizmaster).toEqual({ ...empty, provider: "ollama", model: DEFAULT_SETUP_MODELS.ollama });
    expect(modelsForEveryRole("ollama", "llama3.1").planner.model).toBe("llama3.1");
  });

  it("fills in the provider's China endpoint as the base URL for region china", () => {
    expect(modelsForEveryRole("qwen", "", "china").explainer).toEqual({
      ...empty,
      provider: "qwen",
      model: DEFAULT_SETUP_MODELS.qwen,
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    });
    expect(modelsForEveryRole("qwen", "", "global").explainer.baseUrl).toBe("");
  });

  it("compares models field by field", () => {
    const models = toSettingsForm(SETTINGS).models;
    expect(haveSameModels(models, toSettingsForm(SETTINGS).models)).toBe(true);
    expect(haveSameModels(models, { ...models, reconciler: { ...empty, maxContext: "1" } })).toBe(false);
  });
});
