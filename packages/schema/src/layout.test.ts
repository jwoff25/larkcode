import { describe, expect, it } from "vitest";
import { ConfigSchema, defaultConfig } from "./config.js";
import { defaultLayoutPreset, LayoutFileSchema, LayoutSettingSchema } from "./layout.js";

describe("layout in config", () => {
  it("is optional, and accepts a preset or a saved arrangement", () => {
    expect(ConfigSchema.parse(defaultConfig()).layout).toBeUndefined();
    const pro = { ...defaultConfig(), layout: { preset: "pro" } };
    expect(ConfigSchema.parse(pro).layout).toEqual({ preset: "pro" });
    const custom = { ...defaultConfig(), layout: { preset: "custom", dock: { grid: {}, panels: {} } } };
    expect(ConfigSchema.parse(custom).layout).toEqual({ preset: "custom", dock: { grid: {}, panels: {} } });
  });

  it.each([
    ["an unknown preset", { preset: "wide" }],
    ["custom without an arrangement", { preset: "custom" }],
    ["an arrangement on a preset", { preset: "pro", dock: {} }],
    ["an arrangement that isn't an object", { preset: "custom", dock: [] }],
  ])("rejects %s", (_label, layout) => {
    expect(LayoutSettingSchema.safeParse(layout).success).toBe(false);
  });

  it("matches the default preset to the mode", () => {
    expect(defaultLayoutPreset("learn")).toBe("learner");
    expect(defaultLayoutPreset("pro")).toBe("pro");
    expect(defaultLayoutPreset("custom")).toBe("learner");
  });
});

describe("layout files", () => {
  it("needs the format version, a name and the arrangement", () => {
    const file = { larkcodeLayout: 1, name: "Two screens", dock: { grid: {} } };
    expect(LayoutFileSchema.parse(file)).toEqual(file);
    expect(LayoutFileSchema.safeParse({ ...file, larkcodeLayout: 2 }).success).toBe(false);
    expect(LayoutFileSchema.safeParse({ ...file, name: " " }).success).toBe(false);
    expect(LayoutFileSchema.safeParse({ ...file, extra: true }).success).toBe(false);
  });
});
