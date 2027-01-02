import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { LANGUAGE_NAMES, t, textOf } from "@larkcode/i18n";
import {
  type Checks,
  chunkSettings,
  formatCommandLine,
  type ModelRef,
  type ProjectSettings,
  ProjectSettingsSchema,
  projectSettings,
  ROLE_LABELS,
  RoleSchema,
  withProjectSettings,
} from "@larkcode/schema";
import { LarkCodeError } from "./errors.js";
import { HarnessStore } from "./store.js";

/** What `saveSettings` did. */
export interface SaveSettingsResult {
  /** The settings as saved. */
  settings: ProjectSettings;
  /** One short line per setting that changed, such as `Quiz: gated → off`; empty when nothing changed. */
  changes: string[];
}

/**
 * Saves the settings the desktop app's Settings dialog and `larkcode config` edit to `config.json`, keeping the
 * layout as it is on disk. Works in any phase: quiz and manual test modes take effect at the next step that reads
 * them, models at the next step, and checks at the next check run.
 *
 * `base` is the settings the user started editing from. With it, only what they changed is saved, so a setting that
 * LarkCode wrote meanwhile (the check commands of a new spec) isn't put back to what it was.
 * @throws LarkCodeError when the project has no LarkCode state or `settings` is invalid.
 */
export async function saveSettings(
  projectRoot: string,
  settings: ProjectSettings,
  base?: ProjectSettings,
): Promise<SaveSettingsResult> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  if (!(await store.exists())) {
    throw new LarkCodeError(t`LarkCode isn't set up in ${root}. Set it up in this folder first.`);
  }
  const parsed = ProjectSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "settings"}: ${issue.message}`);
    throw new LarkCodeError(t`These settings can't be saved: ${problems.join("; ")}.`, { cause: parsed.error });
  }
  const config = await store.readConfig();
  const current = projectSettings(config);
  const next = base ? withEdits(current, base, parsed.data) : parsed.data;
  const changes = describeSettingsChanges(current, next);
  // Leave the file alone when nothing changed, so saving an untouched dialog doesn't show up in git.
  if (changes.length > 0) await store.writeConfig(withProjectSettings(config, next));
  return { settings: next, changes };
}

/** `current` with what differs between `base` and `edited`: whole settings, and each role's model on its own. */
function withEdits(current: ProjectSettings, base: ProjectSettings, edited: ProjectSettings): ProjectSettings {
  return {
    ...withChangedEntries(current, base, edited),
    models: withChangedEntries(current.models, base.models, edited.models),
  };
}

/** `current` with each entry that differs between `before` and `after` set as in `after`, or removed when not there. */
function withChangedEntries<T extends object>(current: T, before: T, after: T): T {
  const result = { ...current };
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof T>;
  for (const key of keys) {
    if (isDeepStrictEqual(before[key], after[key])) continue;
    if (after[key] === undefined) delete result[key];
    else result[key] = after[key];
  }
  return result;
}

/** The settings that differ between `before` and `after`, in words. */
export function describeSettingsChanges(before: ProjectSettings, after: ProjectSettings): string[] {
  const changes: string[] = [];
  const compare = (label: string, from: string, to: string) => {
    if (from !== to) changes.push(`${label}: ${from} → ${to}`);
  };
  compare(t`Mode`, before.mode, after.mode);
  compare(t`Conversation language`, languageText(before), languageText(after));
  compare(t`Explanation depth`, before.depth, after.depth);
  compare(t`Quiz`, before.quiz.mode, after.quiz.mode);
  compare(t`Quiz pass mark`, percent(before.quiz.passThreshold), percent(after.quiz.passThreshold));
  compare(t`Manual tests`, before.manualTests.mode, after.manualTests.mode);
  compare(t`Chunk size`, budgetText(before.budget), budgetText(after.budget));
  for (const role of RoleSchema.options) {
    compare(
      t`${capitalise(textOf(ROLE_LABELS[role]))} model`,
      modelText(before.models[role]),
      modelText(after.models[role]),
    );
  }
  for (const command of ["setup", "build", "test", "pictures"] as const) {
    compare(t`${capitalise(command)} command`, commandText(before.checks, command), commandText(after.checks, command));
  }
  compare(t`Check time limit`, timeoutText(before.checks), timeoutText(after.checks));
  compare(t`Preview`, previewText(before.checks), previewText(after.checks));
  compare(t`Built-in skills`, builtinSkillsText(before), builtinSkillsText(after));
  compare(t`Design review`, designReviewText(before), designReviewText(after));
  compare(t`Step-by-step chunks`, onOffText(chunkSettings(before).loop), onOffText(chunkSettings(after).loop));
  compare(t`Lean start`, onOffText(chunkSettings(before).lean), onOffText(chunkSettings(after).lean));
  compare(t`Logic review`, onOffText(chunkSettings(before).review), onOffText(chunkSettings(after).review));
  return changes;
}

function commandText(checks: Checks | undefined, command: "setup" | "build" | "test" | "pictures"): string {
  const words = checks?.[command];
  return words ? formatCommandLine(words) : t`not set`;
}

function languageText({ language }: ProjectSettings): string {
  return language === undefined ? t`same as LarkCode` : LANGUAGE_NAMES[language];
}

function timeoutText(checks: Checks | undefined): string {
  return checks?.timeoutMs === undefined ? t`default` : `${checks.timeoutMs / 1000}s`;
}

function previewText(checks: Checks | undefined): string {
  const preview = checks?.preview;
  if (!preview) return t`not set`;
  return preview.command ? t`${formatCommandLine(preview.command)}, then ${preview.url}` : preview.url;
}

/** Settings without a `design` field keep the config's; absent reads as on. */
function designReviewText(settings: ProjectSettings): string {
  return settings.design?.review === false ? t`off` : t`on`;
}

/** Settings without a `skills` field keep the config's, which `projectSettings` always fills in; absent reads as on. */
function builtinSkillsText(settings: ProjectSettings): string {
  return settings.skills?.builtin === false ? t`off` : t`on`;
}

function onOffText(isOn: boolean): string {
  return isOn ? t`on` : t`off`;
}

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

function budgetText(budget: ProjectSettings["budget"]): string {
  return t`${budget.targetMin}–${budget.targetMax} lines (boilerplate ${budget.boilerplateMax})`;
}

/** Every field of the model, so any change to it shows (and identical models compare equal). */
function modelText(ref: ModelRef | undefined): string {
  if (!ref) return t`not set`;
  const options = [
    ref.baseUrl === undefined ? undefined : t`at ${ref.baseUrl}`,
    ref.apiKeyEnv === undefined ? undefined : t`key ${ref.apiKeyEnv}`,
    ref.maxContext === undefined ? undefined : t`context ${ref.maxContext}`,
    ref.maxOutputTokens === undefined ? undefined : t`output ${ref.maxOutputTokens}`,
    ref.effort === undefined ? undefined : t`effort ${ref.effort}`,
  ].filter((option) => option !== undefined);
  return `${ref.provider} ${ref.model}${options.length > 0 ? ` (${options.join(", ")})` : ""}`;
}
