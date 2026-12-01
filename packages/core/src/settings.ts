import { resolve } from "node:path";
import {
  type ModelRef,
  type ProjectSettings,
  ProjectSettingsSchema,
  projectSettings,
  RoleSchema,
  withProjectSettings,
} from "@stepwise/schema";
import { StepwiseError } from "./errors.js";
import { HarnessStore } from "./store.js";

/** What `saveSettings` did. */
export interface SaveSettingsResult {
  /** The settings as saved. */
  settings: ProjectSettings;
  /** One short line per setting that changed, such as `Quiz: gated → off`; empty when nothing changed. */
  changes: string[];
}

/**
 * Saves the settings the desktop app's Settings dialog edits to `config.json`, keeping every other field (mode,
 * checks, layout) as it is on disk. Works in any phase: quiz and manual test modes take effect at the next step that
 * reads them, and models at the next model call.
 * @throws StepwiseError when the project has no `.harness/` or `settings` is invalid.
 */
export async function saveSettings(projectRoot: string, settings: ProjectSettings): Promise<SaveSettingsResult> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  if (!(await store.exists())) {
    throw new StepwiseError(`No .harness/ in ${root}. Set LarkCode up in this folder first.`);
  }
  const parsed = ProjectSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "settings"}: ${issue.message}`);
    throw new StepwiseError(`These settings can't be saved: ${problems.join("; ")}.`, { cause: parsed.error });
  }
  const config = await store.readConfig();
  await store.writeConfig(withProjectSettings(config, parsed.data));
  return { settings: parsed.data, changes: describeSettingsChanges(projectSettings(config), parsed.data) };
}

/** The settings that differ between `before` and `after`, in words. */
export function describeSettingsChanges(before: ProjectSettings, after: ProjectSettings): string[] {
  const changes: string[] = [];
  const compare = (label: string, from: string, to: string) => {
    if (from !== to) changes.push(`${label}: ${from} → ${to}`);
  };
  compare("Explanation depth", before.depth, after.depth);
  compare("Quiz", before.quiz.mode, after.quiz.mode);
  compare("Quiz pass mark", percent(before.quiz.passThreshold), percent(after.quiz.passThreshold));
  compare("Manual tests", before.manualTests.mode, after.manualTests.mode);
  compare("Chunk size", budgetText(before.budget), budgetText(after.budget));
  for (const role of RoleSchema.options) {
    const from = before.models[role];
    const to = after.models[role];
    if (JSON.stringify(from) !== JSON.stringify(to))
      compare(`${capitalise(role)} model`, modelText(from), modelText(to));
  }
  return changes;
}

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

function budgetText(budget: ProjectSettings["budget"]): string {
  return `${budget.targetMin}–${budget.targetMax} lines (boilerplate ${budget.boilerplateMax})`;
}

function modelText(ref: ModelRef | undefined): string {
  if (!ref) return "not set";
  // List the options too, so a change to one of them reads as a change.
  const options = [
    ref.baseUrl === undefined ? undefined : `at ${ref.baseUrl}`,
    ref.apiKeyEnv === undefined ? undefined : `key ${ref.apiKeyEnv}`,
    ref.maxContext === undefined ? undefined : `context ${ref.maxContext}`,
    ref.maxOutputTokens === undefined ? undefined : `output ${ref.maxOutputTokens}`,
  ].filter((option) => option !== undefined);
  return `${ref.provider} ${ref.model}${options.length > 0 ? ` (${options.join(", ")})` : ""}`;
}
