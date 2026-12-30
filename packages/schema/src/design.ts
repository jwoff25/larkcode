import { z } from "zod";

/** What a colour of the design system is for. Contrast is checked between the roles that sit on each other. */
export const ColorRoleSchema = z.enum([
  "background",
  "surface",
  "text",
  "muted-text",
  "primary",
  "on-primary",
  "accent",
  "border",
  "success",
  "warning",
  "danger",
]);
export type ColorRole = z.infer<typeof ColorRoleSchema>;

/** A colour as `#rgb` or `#rrggbb`. */
export const HexColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "must be a hex colour such as #1f2937");

/** One named colour of the palette, its role, and the colour scheme it belongs to. */
export const DesignColorSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  hex: HexColorSchema,
  role: ColorRoleSchema,
  /** The colour scheme the colour belongs to; a palette with a dark mode lists its dark colours separately. */
  scheme: z.enum(["light", "dark"]).default("light"),
});
export type DesignColor = z.infer<typeof DesignColorSchema>;

/**
 * The design tokens and component kit of a task with a user interface, chosen in the High Level Design: every chunk
 * builds its screens from the kit and these tokens rather than inventing one-off styles.
 */
export const DesignSystemSchema = z.strictObject({
  /**
   * The component kit and where the tokens live, such as "shadcn/ui on Tailwind CSS, tokens in the Tailwind theme"
   * or "plain CSS: tokens as custom properties in one stylesheet".
   */
  kit: z.string().trim().min(1).max(300),
  colors: z.array(DesignColorSchema).min(3).max(24),
  fonts: z.strictObject({
    heading: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(200),
    mono: z.string().trim().min(1).max(200).nullable(),
  }),
  /** Font sizes in px, smallest first. */
  typeScale: z.array(z.number().positive().max(300)).min(3).max(12),
  /** Spacing steps in px, smallest first. */
  spacing: z.array(z.number().nonnegative().max(500)).min(3).max(16),
  /** Corner radii in px, smallest first. */
  radius: z.array(z.number().nonnegative().max(1000)).min(1).max(8),
});
export type DesignSystem = z.infer<typeof DesignSystemSchema>;

/**
 * The views an interface can support, each with the window size, in CSS pixels, that the High Level Design's screen
 * mocks are drawn at for it. The planner lays each mock out for the views the user wants, and the app draws a picture
 * of each.
 */
export const MOCK_VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844 },
  terminal: { width: 880, height: 640 },
} as const;
export type MockViewport = keyof typeof MOCK_VIEWPORTS;

/** The names of `MOCK_VIEWPORTS`, widest first. */
export const MOCK_VIEWS = ["desktop", "tablet", "mobile", "terminal"] as const satisfies readonly MockViewport[];

/** The views named in `words`, as after a ` ```mock ` fence or in the design's list of them; empty when it names none. */
export function mockViewsIn(words: string): MockViewport[] {
  const named = words.toLowerCase().split(/[^a-z]+/);
  return MOCK_VIEWS.filter((view) => named.includes(view));
}

/** Most design references (pictures or pages the user likes) one task keeps. */
export const MAX_DESIGN_REFERENCES = 6;

/** A picture of a design the user likes: an image they attached, or a screenshot of a page they linked. */
export const DesignReferenceSchema = z.strictObject({
  /** The image's path inside LarkCode's state, such as `design/ref-1a2b3c4d.png`. */
  file: z.string().regex(/^design\/[\w.-]+\.(?:png|jpg|gif|webp)$/),
  mediaType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  /** Where it came from: `attachment`, or the URL of the page it is a screenshot of. */
  source: z.union([z.literal("attachment"), z.url()]),
  /** What LarkCode measured on a linked page (colours, fonts, sizes), for the planner; absent for images. */
  measured: z.string().max(4000).optional(),
});
export type DesignReference = z.infer<typeof DesignReferenceSchema>;

/** `design.json`: the current task's design system and the design references the user gave. */
export const DesignFileSchema = z.strictObject({
  system: DesignSystemSchema.nullable(),
  references: z.array(DesignReferenceSchema).max(MAX_DESIGN_REFERENCES),
  /** The task keeps the look an earlier task gave the project, so what its pages already show is part of the design. */
  isContinued: z.boolean().optional(),
});
export type DesignFile = z.infer<typeof DesignFileSchema>;

/** The design file of a task without a user interface or references. */
export const EMPTY_DESIGN_FILE: DesignFile = { system: null, references: [] };

/** The lowest WCAG 2.2 AA contrast for normal text. */
export const MIN_TEXT_CONTRAST = 4.5;
/** The lowest WCAG 2.2 AA contrast for large text (24 px, or 18.5 px bold) and for the edges of controls. */
export const MIN_LARGE_TEXT_CONTRAST = 3;

/** `[r, g, b]` (0 to 255) of a `#rgb` or `#rrggbb` colour. */
export function hexToRgb(hex: string): [number, number, number] {
  const digits = hex.replace("#", "");
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits;
  const value = Number.parseInt(full, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** The WCAG relative luminance of an sRGB colour, from 0 (black) to 1 (white). */
export function relativeLuminance([r, g, b]: readonly [number, number, number]): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The WCAG contrast ratio of two colours, from 1 (the same) to 21 (black on white). */
export function contrastRatio(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const [first, second] = [relativeLuminance(a), relativeLuminance(b)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** The text roles that must reach `MIN_TEXT_CONTRAST` on each background role. */
const TEXT_PAIRS: readonly (readonly [ColorRole, ColorRole])[] = [
  ["text", "background"],
  ["text", "surface"],
  ["muted-text", "background"],
  ["muted-text", "surface"],
  ["on-primary", "primary"],
];

/**
 * What is wrong with a design system's palette: text roles whose contrast on their backgrounds is below WCAG AA, in
 * each colour scheme, and a scheme without a background and a text colour. Empty when it is fine.
 */
export function paletteProblems(system: Pick<DesignSystem, "colors">): string[] {
  const schemes = [...new Set(system.colors.map((color) => color.scheme))];
  return schemes.flatMap((scheme) => {
    const colors = system.colors.filter((color) => color.scheme === scheme);
    const byRole = (role: ColorRole) => colors.filter((color) => color.role === role);
    const problems: string[] = [];
    if (byRole("background").length === 0 || byRole("text").length === 0) {
      problems.push(`The ${scheme} palette needs a colour for the background role and one for the text role.`);
    }
    for (const [fore, back] of TEXT_PAIRS) {
      for (const text of byRole(fore)) {
        for (const ground of byRole(back)) {
          const ratio = contrastRatio(hexToRgb(text.hex), hexToRgb(ground.hex));
          if (ratio < MIN_TEXT_CONTRAST) {
            problems.push(
              `${text.name} (${text.hex}, ${fore}) on ${ground.name} (${ground.hex}, ${back}) has a contrast of ` +
                `${ratio.toFixed(2)}:1 in the ${scheme} palette; text needs at least ${MIN_TEXT_CONTRAST}:1. ` +
                `Darken or lighten one of them.`,
            );
          }
        }
      }
    }
    return problems;
  });
}
