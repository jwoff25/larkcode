import { DesignSystemSchema } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import {
  continuedDesignSystem,
  DESIGN_SYSTEM_HEADING,
  keepsLook,
  offPaletteIssues,
  renderDesignSystem,
} from "./design-system.js";

const system = DesignSystemSchema.parse({
  kit: "shadcn/ui on Tailwind CSS, tokens in the main stylesheet's @theme",
  colors: [
    { name: "Paper", hex: "#FFFFFF", role: "background" },
    { name: "Ink", hex: "#1f2937", role: "text" },
    { name: "Lark", hex: "#b45309", role: "primary" },
    { name: "Night", hex: "#111827", role: "background", scheme: "dark" },
  ],
  fonts: { heading: "Fraunces", body: "Inter", mono: null },
  typeScale: [14, 16, 20, 28],
  spacing: [4, 8, 16],
  radius: [6, 12],
});

describe("renderDesignSystem", () => {
  it("renders the kit, a palette table and the scales", () => {
    expect(renderDesignSystem(system)).toBe(
      [
        DESIGN_SYSTEM_HEADING.message,
        "**Kit:** shadcn/ui on Tailwind CSS, tokens in the main stylesheet's @theme",
        "| Colour | Hex | Role | Scheme |\n| --- | --- | --- | --- |\n| Paper | `#FFFFFF` | background | light |\n" +
          "| Ink | `#1f2937` | text | light |\n| Lark | `#b45309` | primary | light |\n" +
          "| Night | `#111827` | background | dark |",
        "- **Fonts:** heading Fraunces, body Inter\n- **Type scale:** 14, 16, 20, 28 px\n- **Spacing:** 4, 8, 16 px\n" +
          "- **Corner radius:** 6, 12 px",
      ].join("\n\n"),
    );
  });
});

describe("continuedDesignSystem", () => {
  it("puts back a colour and a size the new draft left out", () => {
    const drafted = {
      ...system,
      colors: system.colors.filter((color) => color.name !== "Lark"),
      typeScale: [14, 16, 24, 28],
    };
    const continued = continuedDesignSystem(system, drafted);
    expect(continued?.colors.map((color) => color.name)).toEqual(["Paper", "Ink", "Night", "Lark"]);
    expect(continued?.typeScale).toEqual([14, 16, 20, 24, 28]);
  });

  it("puts back the spacing, the corner radii and the monospace font the new draft doesn't use", () => {
    const known = { ...system, fonts: { ...system.fonts, mono: "Menlo" } };
    const continued = continuedDesignSystem(known, { ...system, spacing: [8, 16, 24], radius: [6] });
    expect(continued).toMatchObject({ fonts: known.fonts, spacing: [4, 8, 16, 24], radius: [6, 12] });
  });

  it("puts back most of a large palette when the draft names only a few of its colours", () => {
    const extra = ["#ff8a73", "#0f766e", "#7c3aed", "#be185d", "#4d7c0f"].map((hex, i) => ({
      name: `Extra ${i}`,
      hex,
      role: "accent" as const,
      scheme: "light" as const,
    }));
    const known = { ...system, colors: [...system.colors, ...extra] };
    expect(continuedDesignSystem(known, system)?.colors).toEqual(known.colors);
  });

  it("leaves a new look alone", () => {
    const colors = system.colors.map((color, i) => ({
      ...color,
      hex: ["#fdf2f8", "#500724", "#be185d", "#022c22"][i] ?? "",
    }));
    const drafted = { ...system, colors };
    expect(keepsLook(system, drafted)).toBe(false);
    expect(continuedDesignSystem(system, drafted)).toBe(drafted);
  });

  it("keeps a task without a user interface, or a first one, as drafted", () => {
    expect(continuedDesignSystem(system, null)).toBeNull();
    expect(continuedDesignSystem(null, system)).toBe(system);
    expect(keepsLook(null, system)).toBe(false);
  });
});

describe("offPaletteIssues", () => {
  it("names one-off colours in a UI file, and lets black and white through", () => {
    const css = ".card { color: #1F2937; background: #fff; border: 1px solid #3b82f6; box-shadow: 0 0 0 #000; }";
    expect(offPaletteIssues([{ path: "src/app.css", content: css }], system)).toEqual([
      "src/app.css uses colours that aren't in the design system's palette: #3b82f6. Use the design tokens (the " +
        "palette in the HLD's design system) instead of one-off colours.",
    ]);
  });

  it("finds colours in Tailwind classes and JSX, but not in links to anchors", () => {
    const tsx = '<a href="#add" className="bg-[#e11d48] text-[#b45309]" style={{ color: "#abc" }}>+</a>';
    expect(offPaletteIssues([{ path: "src/App.tsx", content: tsx }], system)[0]).toMatch(/palette: #e11d48, #aabbcc\./);
  });

  it("lets the file that defines the tokens hold shades of its own", () => {
    const tokens = ":root { --background: #ffffff; --foreground: #1f2937; --primary: #b45309; --primary-50: #fff7ed; }";
    expect(offPaletteIssues([{ path: "src/index.css", content: tokens }], system)).toEqual([]);
  });

  it("checks nothing without a design system, or in files that aren't UI code", () => {
    expect(offPaletteIssues([{ path: "src/app.css", content: "a { color: #3b82f6 }" }], null)).toEqual([]);
    expect(offPaletteIssues([{ path: "notes.md", content: "#3b82f6" }], system)).toEqual([]);
  });
});
