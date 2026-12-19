import { describe, expect, it } from "vitest";
import { contrastRatio, DesignFileSchema, DesignSystemSchema, hexToRgb, paletteProblems } from "./design.js";

const system = {
  kit: "plain CSS: tokens as custom properties",
  colors: [
    { name: "Paper", hex: "#ffffff", role: "background" },
    { name: "Ink", hex: "#1f2937", role: "text" },
    { name: "Lark", hex: "#b45309", role: "primary" },
    { name: "On lark", hex: "#ffffff", role: "on-primary" },
  ],
  fonts: { heading: "Fraunces", body: "Inter", mono: null },
  typeScale: [14, 16, 20, 28],
  spacing: [4, 8, 16, 24],
  radius: [6],
};

describe("contrastRatio", () => {
  it("is 21:1 for black on white and 1:1 for a colour on itself", () => {
    expect(contrastRatio(hexToRgb("#000"), hexToRgb("#ffffff"))).toBeCloseTo(21, 5);
    expect(contrastRatio(hexToRgb("#777777"), hexToRgb("#777"))).toBe(1);
  });

  it("matches the WCAG value for a mid grey on white", () => {
    expect(contrastRatio(hexToRgb("#767676"), hexToRgb("#ffffff"))).toBeCloseTo(4.54, 2);
  });
});

describe("paletteProblems", () => {
  it("passes a palette whose text roles reach 4.5:1, defaulting colours to the light scheme", () => {
    const parsed = DesignSystemSchema.parse(system);
    expect(parsed.colors[0]?.scheme).toBe("light");
    expect(paletteProblems(parsed)).toEqual([]);
  });

  it("names each text colour that is too faint on its background, per scheme", () => {
    const parsed = DesignSystemSchema.parse({
      ...system,
      colors: [
        ...system.colors,
        { name: "Fog", hex: "#9ca3af", role: "muted-text" },
        { name: "Night", hex: "#111827", role: "background", scheme: "dark" },
        { name: "Moon", hex: "#374151", role: "text", scheme: "dark" },
      ],
    });
    const problems = paletteProblems(parsed);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(
      /^Fog \(#9ca3af, muted-text\) on Paper \(#ffffff, background\) has a contrast of 2\.5\d:1 in the light palette/,
    );
    expect(problems[1]).toMatch(/^Moon .* in the dark palette/);
  });

  it("asks for a background and a text colour in every scheme", () => {
    const parsed = DesignSystemSchema.parse({
      ...system,
      colors: [...system.colors, { name: "Night", hex: "#111827", role: "background", scheme: "dark" }],
    });
    expect(paletteProblems(parsed)).toEqual([
      "The dark palette needs a colour for the background role and one for the text role.",
    ]);
  });
});

describe("DesignFileSchema", () => {
  it("keeps reference images inside .harness/design/", () => {
    const reference = { file: "design/ref-1a2b.png", mediaType: "image/png", source: "https://example.com/" };
    expect(DesignFileSchema.safeParse({ system: null, references: [reference] }).success).toBe(true);
    expect(
      DesignFileSchema.safeParse({ system: null, references: [{ ...reference, file: "../secrets.png" }] }).success,
    ).toBe(false);
  });

  it("refuses a colour that isn't hex", () => {
    const result = DesignSystemSchema.safeParse({ ...system, colors: [{ name: "Red", hex: "red", role: "text" }] });
    expect(result.success).toBe(false);
  });
});
