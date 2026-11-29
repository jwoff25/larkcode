import { z } from "zod";
import { assertNever } from "./assert.js";
import type { Mode } from "./config.js";

/** The built-in panel arrangements of the desktop app. */
export const LayoutPresetSchema = z.enum(["learner", "pro", "minimal"]);
export type LayoutPreset = z.infer<typeof LayoutPresetSchema>;

/**
 * A panel arrangement as the desktop app's docking library serialises it. Kept opaque here: the app checks it when
 * it loads it and falls back to a preset if it doesn't fit.
 */
export const DockLayoutSchema = z.record(z.string(), z.unknown());
export type DockLayout = z.infer<typeof DockLayoutSchema>;

/** The layout a project uses: one of the presets, or an arrangement saved from the app. */
export const LayoutSettingSchema = z.discriminatedUnion("preset", [
  z.strictObject({ preset: LayoutPresetSchema }),
  z.strictObject({ preset: z.literal("custom"), dock: DockLayoutSchema }),
]);
export type LayoutSetting = z.infer<typeof LayoutSettingSchema>;

/** Format version of an exported layout file. */
export const LAYOUT_FILE_VERSION = 1;

/** A layout exported from the app to share: `larkcode-layout.json`. */
export const LayoutFileSchema = z.strictObject({
  larkcodeLayout: z.literal(LAYOUT_FILE_VERSION),
  name: z.string().trim().min(1).max(100),
  dock: DockLayoutSchema,
});
export type LayoutFile = z.infer<typeof LayoutFileSchema>;

/** Largest layout file the app reads, in bytes. A real arrangement is a few kilobytes. */
export const MAX_LAYOUT_FILE_BYTES = 256 * 1024;

/** The preset a project starts with when its config names none: the one that matches its mode. */
export function defaultLayoutPreset(mode: Mode): LayoutPreset {
  switch (mode) {
    case "learn":
    case "custom":
      return "learner";
    case "pro":
      return "pro";
    default:
      return assertNever(mode);
  }
}
