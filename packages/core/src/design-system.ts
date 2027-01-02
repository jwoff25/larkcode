import { extname } from "node:path";
import { type Language, msg, textOf, translator } from "@larkcode/i18n";
import { type DesignSystem, hexToRgb } from "@larkcode/schema";
import { isNearAny } from "./page-audit.js";
import { WEB_EXTENSIONS } from "./ui-skills.js";

/** The heading of the design system inside the HLD's design direction (see `renderDesignSystem`). */
export const DESIGN_SYSTEM_HEADING = msg("### Design system");

/**
 * How the planner picks the design system: a real component kit and a set of tokens every chunk builds from, so the
 * chunks assemble well-made parts instead of inventing styles one at a time.
 */
export const DESIGN_SYSTEM_RULE =
  "- designSystem: for work with a user interface, the component kit and design tokens every chunk builds from, " +
  "matching designDirection; null for work without one and for a terminal interface. kit: start from a real, well-made component kit rather " +
  "than hand-made styles: the kit the project already uses if it has one; otherwise shadcn/ui on Tailwind CSS for " +
  "React, shadcn-vue on Tailwind for Vue, shadcn-svelte on Tailwind for Svelte, plain CSS with the tokens as custom " +
  "properties in one stylesheet (plus base classes for buttons, inputs and cards) for a page without a framework, " +
  "and the platform's own components (SwiftUI, Material 3, Flutter's Material) for native apps. Say where the " +
  "tokens live (the Tailwind theme, one stylesheet of custom properties, the platform theme). colors: the palette, " +
  "each with a role (background, surface, text, muted-text, primary, on-primary, accent, border, success, " +
  "warning, danger); every text role must reach 4.5:1 contrast on the backgrounds it sits on (LarkCode checks " +
  "this and sends a palette that fails back); add the dark colours with scheme dark only when the design has a " +
  "dark mode. fonts: the heading, body and (or null) monospace families. typeScale, spacing (on a 4 or 8 px grid) " +
  "and radius: the steps in px, smallest first.";

/** Tells the planner to take the look from the design references the user gave. */
export const DESIGN_REFERENCE_RULE =
  "When design references are attached (pictures of designs the user likes, or screenshots of pages they linked, " +
  "with what LarkCode measured on them), base designDirection and designSystem on them: take their palette, type, " +
  "spacing, corner radius and feel (adjusted where needed to meet contrast), and record in decisions what you took " +
  "from which reference.";

/** The design system as Markdown, for the HLD's design direction. */
export function renderDesignSystem(system: DesignSystem, language: Language = "en"): string {
  const say = translator(language);
  const colors = [
    say`| Colour | Hex | Role | Scheme |`,
    "| --- | --- | --- | --- |",
    ...system.colors.map((c) => `| ${c.name} | \`${c.hex}\` | ${c.role} | ${c.scheme} |`),
  ].join("\n");
  const fonts = [
    say`heading ${system.fonts.heading}`,
    say`body ${system.fonts.body}`,
    ...(system.fonts.mono === null ? [] : [say`monospace ${system.fonts.mono}`]),
  ].join(", ");
  return [
    textOf(DESIGN_SYSTEM_HEADING, language),
    say`**Kit:** ${system.kit}`,
    colors,
    [
      say`- **Fonts:** ${fonts}`,
      say`- **Type scale:** ${system.typeScale.join(", ")} px`,
      say`- **Spacing:** ${system.spacing.join(", ")} px`,
      say`- **Corner radius:** ${system.radius.join(", ")} px`,
    ].join("\n"),
  ].join("\n\n");
}

/** The most colours and steps of each scale a design system may have (see `DesignSystemSchema`). */
const MAX_COLORS = 24;
const MAX_TYPE_SIZES = 12;
const MAX_SPACING_STEPS = 16;
const MAX_RADII = 8;

/**
 * Whether a drafted design system keeps the look of the one before it: at least half of its colours come from there.
 * How many it left out says nothing, since a short HLD names only the few colours its work needs.
 */
export function keepsLook(known: DesignSystem | null, drafted: DesignSystem | null): boolean {
  if (known === null || drafted === null) return known !== null;
  return missingColors(drafted, known).length <= drafted.colors.length / 2;
}

/**
 * The design system of a project after a task in it. The task's HLD lists only the parts its screens use, and the checks
 * would have the chunker take the rest out of screens the user approved. So unless the task brings a new look, what is
 * missing is put back.
 */
export function continuedDesignSystem(known: DesignSystem | null, drafted: DesignSystem | null): DesignSystem | null {
  if (known === null || drafted === null || !keepsLook(known, drafted)) return drafted;
  return {
    ...drafted,
    colors: [...drafted.colors, ...missingColors(known, drafted)].slice(0, MAX_COLORS),
    fonts: { ...drafted.fonts, mono: drafted.fonts.mono ?? known.fonts.mono },
    typeScale: joinedSteps(drafted.typeScale, known.typeScale, MAX_TYPE_SIZES),
    spacing: joinedSteps(drafted.spacing, known.spacing, MAX_SPACING_STEPS),
    radius: joinedSteps(drafted.radius, known.radius, MAX_RADII),
  };
}

/** The steps of both scales, smallest first; only the `drafted` ones when together they are more than `max`. */
function joinedSteps(drafted: number[], known: readonly number[], max: number): number[] {
  const steps = [...new Set([...drafted, ...known])].sort((a, b) => a - b);
  return steps.length > max ? drafted : steps;
}

/** The colours of `system` that `other` doesn't have. */
function missingColors(system: DesignSystem, other: DesignSystem): DesignSystem["colors"] {
  const palette = other.colors.map((color) => hexToRgb(color.hex));
  return system.colors.filter((color) => !isNearAny(color.hex, palette));
}

/** `system` with `hexes` in its palette too, for checks that ask only whether a colour is known. */
export function withColors(system: DesignSystem | null, hexes: readonly string[]): DesignSystem | null {
  if (system === null) return null;
  const known = hexes.map((hex) => ({ name: "In use", hex, role: "accent" as const, scheme: "light" as const }));
  return { ...system, colors: [...system.colors, ...known] };
}

/** How many palette colours a file must hold to count as the file that defines the tokens. */
const TOKEN_FILE_MIN_COLORS = 3;

/**
 * Colour literals in source: `#rrggbb(aa)` anywhere, and the short `#rgb(a)` only after `:`, `[`, `(` or `,` (and maybe
 * a quote), as in CSS, Tailwind classes and style objects, so `href="#add"` isn't read as a colour.
 */
const HEX_LITERAL = /#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b|(?<=[:[(,]\s*["'`]?)#[0-9a-fA-F]{3,4}\b/g;

/**
 * The web UI files a chunk changed that use colours outside the design system's palette, as issues for the chunker.
 * The file that defines the tokens (one holding several palette colours) may define shades of its own; every other
 * file should use the tokens. Black, white and the colours in `approvedSources` (the mocks, and the
 * files before the chunk, which the user may have changed) are always allowed.
 */
export function offPaletteIssues(
  files: readonly { path: string; content: string }[],
  system: DesignSystem | null,
  approvedSources: readonly string[] = [],
): string[] {
  if (!system) return [];
  const palette = [...system.colors.map((c) => c.hex), ...approvedSources.flatMap(hexColorsIn)].map(hexToRgb);
  return files.flatMap(({ path, content }) => {
    if (!WEB_EXTENSIONS.has(extname(path).toLowerCase()) && !/\.(?:[jt]sx?|mjs)$/i.test(path)) return [];
    const colors = hexColorsIn(content);
    const inPalette = colors.filter((hex) => isNearAny(hex, palette));
    if (inPalette.length >= TOKEN_FILE_MIN_COLORS) return [];
    const stray = colors.filter((hex) => !isNearAny(hex, palette));
    if (stray.length === 0) return [];
    return [
      `${path} uses colours that aren't in the design system's palette: ${stray.slice(0, 8).join(", ")}. Use the ` +
        "design tokens (the palette in the HLD's design system) instead of one-off colours.",
    ];
  });
}

/** The colours written as hex in some source, without repeats. */
export function hexColorsIn(source: string): string[] {
  return [...new Set((source.match(HEX_LITERAL) ?? []).map((hex) => normaliseHex(hex)))];
}

/** `#abc`, `#abcd`, `#aabbcc` or `#aabbccdd` as lower-case `#aabbcc` (alpha dropped). */
function normaliseHex(hex: string): string {
  const digits = hex.slice(1).toLowerCase();
  const full = digits.length <= 4 ? [...digits.slice(0, 3)].map((d) => d + d).join("") : digits.slice(0, 6);
  return `#${full}`;
}
