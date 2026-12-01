import { describe, expect, it } from "vitest";
import { parseSettingsForm, type SettingsForm, toSettingsForm } from "./settings-form.js";
import { SETTINGS } from "./test-fixtures.js";

function form(changes: Partial<SettingsForm> = {}): SettingsForm {
  return { ...toSettingsForm(SETTINGS), ...changes };
}

describe("the settings form", () => {
  it("round-trips settings through the form unchanged", () => {
    expect(parseSettingsForm(toSettingsForm(SETTINGS))).toEqual({ ok: true, settings: SETTINGS });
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
});
