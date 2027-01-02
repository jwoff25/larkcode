import { LarkCodeError } from "@larkcode/core";
import { t } from "@larkcode/i18n";
import {
  applyModePreset,
  type CheckCommands,
  chunkSettings,
  DepthSchema,
  EnvVarNameSchema,
  formatCommandLine,
  LanguageSchema,
  ManualTestModeSchema,
  type ModelRef,
  ModeSchema,
  type ProjectSettings,
  ProviderKindSchema,
  parseCommandLine,
  QuizModeSchema,
  type Role,
  RoleSchema,
  ThinkingEffortSchema,
} from "@larkcode/schema";
import type { z } from "zod";

/** A model's fields that `models.<role>.<field>` sets, besides `provider` and `model`. */
const MODEL_OPTIONS = ["baseUrl", "apiKeyEnv", "maxContext", "maxOutputTokens", "effort"] as const;
type ModelOption = (typeof MODEL_OPTIONS)[number];
const CHECK_COMMANDS = ["setup", "build", "test", "pictures"] as const satisfies readonly (keyof CheckCommands)[];
const BUDGET_FIELDS = ["targetMin", "targetMax", "boilerplateMax"] as const;

/** The keys `larkcode config set` takes, for help and error messages. `<role>` is a role name or `all`. */
export const SETTING_KEYS = [
  "mode",
  "language",
  "depth",
  "quiz.mode",
  "quiz.passThreshold",
  "manualTests.mode",
  ...BUDGET_FIELDS.map((field) => `budget.${field}`),
  "models.<role>",
  "models.<role>.provider",
  "models.<role>.model",
  ...MODEL_OPTIONS.map((field) => `models.<role>.${field}`),
  ...CHECK_COMMANDS.map((command) => `checks.${command}`),
  "checks.timeoutMs",
  "checks.preview.command",
  "checks.preview.url",
  "skills.builtin",
  "design.review",
  "chunks.loop",
  "chunks.review",
  "chunks.lean",
] as const;

/** Every setting as `[key, value]` lines, in the order `larkcode config` shows them. Unset optional fields are left out. */
export function settingLines(settings: ProjectSettings): [string, string][] {
  const lines: [string, string][] = [
    ["mode", settings.mode],
    ["language", settings.language ?? t`same as LarkCode`],
    ["depth", settings.depth],
    ["quiz.mode", settings.quiz.mode],
    ["quiz.passThreshold", `${settings.quiz.passThreshold} (${Math.round(settings.quiz.passThreshold * 100)}%)`],
    ["manualTests.mode", settings.manualTests.mode],
    ...BUDGET_FIELDS.map((field): [string, string] => [`budget.${field}`, String(settings.budget[field])]),
  ];
  for (const role of RoleSchema.options) {
    const ref = settings.models[role];
    lines.push([`models.${role}`, ref ? `${ref.provider}:${ref.model}` : t`not set`]);
    for (const option of MODEL_OPTIONS) {
      const value = ref?.[option];
      if (value !== undefined) lines.push([`models.${role}.${option}`, String(value)]);
    }
  }
  for (const command of CHECK_COMMANDS) {
    const words = settings.checks?.[command];
    lines.push([`checks.${command}`, words ? formatCommandLine(words) : t`not set`]);
  }
  const timeoutMs = settings.checks?.timeoutMs;
  lines.push(["checks.timeoutMs", timeoutMs === undefined ? "default" : String(timeoutMs)]);
  const preview = settings.checks?.preview;
  lines.push(["checks.preview.command", preview?.command ? formatCommandLine(preview.command) : t`not set`]);
  lines.push(["checks.preview.url", preview?.url ?? t`not set`]);
  lines.push(["skills.builtin", settings.skills?.builtin === false ? "off" : "on"]);
  lines.push(["design.review", settings.design?.review === false ? "off" : "on"]);
  const { loop, review, lean } = chunkSettings(settings);
  lines.push(["chunks.loop", loop ? "on" : "off"], ["chunks.review", review ? "on" : "off"]);
  lines.push(["chunks.lean", lean ? "on" : "off"]);
  return lines;
}

/**
 * `settings` with the setting at `key` changed to `value`, or removed when `value` is undefined (`larkcode config
 * unset`). Setting `mode` also applies that mode's preset, as choosing it in the desktop app does. Values are checked
 * here only as far as needed to place them; `saveSettings` validates the result as a whole.
 * @throws LarkCodeError for an unknown key, a value of the wrong kind, or a key that can't be unset.
 */
export function applySetting(settings: ProjectSettings, key: string, value: string | undefined): ProjectSettings {
  const [section, name, field, ...extra] = key.split(".");
  if (extra.length > 0) throw unknownKey(key);
  const required = (): string => {
    if (value === undefined) throw new LarkCodeError(t`${key} can't be unset; set it to another value instead.`);
    return value;
  };
  if (section === "mode" && name === undefined) return applyModePreset(settings, choice(ModeSchema, key, required()));
  if (section === "language" && name === undefined) {
    const { language: _old, ...rest } = settings;
    return value === undefined ? rest : { ...rest, language: choice(LanguageSchema, key, value) };
  }
  if (section === "depth" && name === undefined) return { ...settings, depth: choice(DepthSchema, key, required()) };
  if (section === "quiz" && field === undefined) {
    if (name === "mode")
      return { ...settings, quiz: { ...settings.quiz, mode: choice(QuizModeSchema, key, required()) } };
    if (name === "passThreshold")
      return { ...settings, quiz: { ...settings.quiz, passThreshold: fraction(key, required()) } };
  }
  if (section === "manualTests" && name === "mode" && field === undefined) {
    return { ...settings, manualTests: { mode: choice(ManualTestModeSchema, key, required()) } };
  }
  if (section === "budget" && field === undefined && isOneOf(BUDGET_FIELDS, name)) {
    return { ...settings, budget: { ...settings.budget, [name]: wholeNumber(key, required()) } };
  }
  if (section === "models" && name !== undefined) {
    const roles = name === "all" ? RoleSchema.options : [choice(RoleSchema, key, name, t`a role name or all`)];
    let models = settings.models;
    for (const role of roles) models = { ...models, [role]: changeModel(models[role], role, key, field, value) };
    // Unsetting a role's model leaves `undefined` behind; drop it so the config has no such key.
    return { ...settings, models: Object.fromEntries(Object.entries(models).filter(([, ref]) => ref !== undefined)) };
  }
  if (section === "checks" && name === "preview" && (field === "command" || field === "url")) {
    return withPreview(
      settings,
      field,
      value === undefined ? undefined : field === "url" ? value : command(key, value),
    );
  }
  if (section === "checks" && field === undefined && name !== undefined) {
    const checks = { ...settings.checks };
    if (isOneOf(CHECK_COMMANDS, name)) checks[name] = value === undefined ? undefined : command(key, value);
    else if (name === "timeoutMs") checks.timeoutMs = value === undefined ? undefined : wholeNumber(key, value);
    else throw unknownKey(key);
    const kept = Object.fromEntries(Object.entries(checks).filter(([, setting]) => setting !== undefined));
    const { checks: _old, ...rest } = settings;
    return Object.keys(kept).length === 0 ? rest : { ...rest, checks: kept };
  }
  if (section === "design" && name === "review" && field === undefined) {
    return { ...settings, design: { review: value === undefined ? true : onOff(key, value) } };
  }
  if (section === "chunks" && (name === "loop" || name === "review" || name === "lean") && field === undefined) {
    const isOn = value === undefined ? true : onOff(key, value);
    return { ...settings, chunks: { ...chunkSettings(settings), [name]: isOn } };
  }
  if (section === "skills" && name === "builtin" && field === undefined) {
    // Unsetting goes back to the default, on.
    return { ...settings, skills: { builtin: value === undefined ? true : onOff(key, value) } };
  }
  throw unknownKey(key);
}

/**
 * `settings` with the preview's command or URL changed (or removed). Without a URL there is no preview; a command
 * without one is caught by `saveSettings`.
 */
function withPreview(
  settings: ProjectSettings,
  field: "command" | "url",
  value: string | string[] | undefined,
): ProjectSettings {
  const { preview, ...checks } = settings.checks ?? {};
  const loose: Record<string, unknown> = { ...preview, [field]: value };
  const changed = Object.fromEntries(Object.entries(loose).filter(([, setting]) => setting !== undefined));
  const kept = Object.keys(changed).length === 0 ? checks : { ...checks, preview: changed };
  const { checks: _old, ...rest } = settings;
  // A loose object: `saveSettings` checks the preview's shape (a command needs a URL).
  return Object.keys(kept).length === 0 ? rest : { ...rest, checks: kept as ProjectSettings["checks"] };
}

/** "on" or "off" (also "true" or "false") as a boolean. */
function onOff(key: string, text: string): boolean {
  const word = text.trim().toLowerCase();
  if (word === "on" || word === "true") return true;
  if (word === "off" || word === "false") return false;
  throw new LarkCodeError(t`${key} takes on or off, not "${text}".`);
}

/** One role's model after `models.<role>[.<field>]` is set to `value` (or unset). */
function changeModel(
  ref: ModelRef | undefined,
  role: Role,
  key: string,
  field: string | undefined,
  value: string | undefined,
): ModelRef | undefined {
  if (field === undefined) return value === undefined ? undefined : modelFromText(key, value);
  if (!ref) {
    throw new LarkCodeError(
      t`The ${role} role has no model yet. Set one first, such as "larkcode config set models.${role} anthropic:claude-sonnet-5-5".`,
    );
  }
  // Built loosely: `saveSettings` checks the whole model (an OpenAI-compatible one needs its baseUrl, and so on).
  const loose: Record<string, unknown> = { ...ref };
  if (field === "provider" || field === "model") {
    if (value === undefined)
      throw new LarkCodeError(t`${key} can't be unset; unset models.${role} to remove the model.`);
    loose[field] = field === "provider" ? choice(ProviderKindSchema, key, value) : value;
  } else if (isOneOf(MODEL_OPTIONS, field)) {
    loose[field] = value === undefined ? undefined : modelOption(field, key, value);
  } else {
    throw unknownKey(key);
  }
  return Object.fromEntries(Object.entries(loose).filter(([, setting]) => setting !== undefined)) as ModelRef;
}

/** "anthropic:claude-sonnet-5-5" as a model with no other options. */
function modelFromText(key: string, text: string): ModelRef {
  const colon = text.indexOf(":");
  const model = text.slice(colon + 1).trim();
  if (colon < 0 || model === "") {
    throw new LarkCodeError(t`${key} takes provider:model, such as anthropic:claude-sonnet-5-5.`);
  }
  const provider = choice(ProviderKindSchema, key, text.slice(0, colon).trim());
  // A loose object again: an OpenAI-compatible model needs a baseUrl, which `saveSettings` asks for.
  return { provider, model } as ModelRef;
}

function modelOption(field: ModelOption, key: string, value: string): string | number {
  switch (field) {
    case "baseUrl":
      return value;
    case "apiKeyEnv":
      return choiceOf(EnvVarNameSchema, key, value, t`an environment variable name, such as WORK_ANTHROPIC_KEY`);
    case "maxContext":
    case "maxOutputTokens":
      return wholeNumber(key, value);
    case "effort":
      return choice(ThinkingEffortSchema, key, value);
  }
}

function command(key: string, text: string): string[] {
  const parsed = parseCommandLine(text);
  if (!parsed.ok) throw new LarkCodeError(t`${key}: ${parsed.error} Quote the whole command, such as "npm run build".`);
  return parsed.command;
}

function wholeNumber(key: string, text: string): number {
  if (!/^\d+$/.test(text.trim()) || Number(text) <= 0) throw new LarkCodeError(t`${key} takes a whole number above 0.`);
  return Number(text);
}

/** A fraction from 0 to 1, given as one (0.8) or as a percentage (80%). */
function fraction(key: string, text: string): number {
  const trimmed = text.trim();
  const isPercent = trimmed.endsWith("%");
  const number = Number(isPercent ? trimmed.slice(0, -1) : trimmed);
  const result = isPercent ? number / 100 : number;
  if (trimmed === "" || trimmed === "%" || !Number.isFinite(result) || result < 0 || result > 1) {
    throw new LarkCodeError(t`${key} takes a number from 0 to 1, or a percentage such as 80%.`);
  }
  return result;
}

function choice<T extends string>(schema: z.ZodEnum<Record<T, T>>, key: string, value: string, what?: string): T {
  return choiceOf(schema, key, value, what ?? t`one of ${schema.options.join(", ")}`);
}

function choiceOf<T>(schema: z.ZodType<T>, key: string, value: string, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new LarkCodeError(t`${key} takes ${what}, not "${value}".`);
  return parsed.data;
}

function isOneOf<T extends string>(options: readonly T[], value: string | undefined): value is T {
  return options.some((option) => option === value);
}

function unknownKey(key: string): LarkCodeError {
  return new LarkCodeError(
    t`There is no setting called ${key}. The settings are: ${SETTING_KEYS.join(", ")} (<role> is ${RoleSchema.options.join(", ")} or all).`,
  );
}
