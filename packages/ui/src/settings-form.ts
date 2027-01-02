import { type Language, type Message, msg, t, textOf } from "@larkcode/i18n";
import {
  type Checks,
  chunkSettings,
  DEFAULT_SETUP_MODELS,
  formatCommandLine,
  type ManualTestMode,
  type Mode,
  type ModelRef,
  modePreset,
  PROVIDER_ENDPOINTS,
  type ProjectSettings,
  ProjectSettingsSchema,
  type ProviderKind,
  ProviderKindSchema,
  parseCommandLine,
  type QuizMode,
  type Region,
  type Role,
  RoleSchema,
  type SetupProvider,
  SetupProviderSchema,
  type ThinkingEffort,
} from "@larkcode/schema";

/** One role's model as the Settings dialog edits it: every field as typed. An empty provider means "not set". */
export type ModelFields = {
  provider: ProviderKind | "";
  model: string;
  baseUrl: string;
  apiKeyEnv: string;
  maxContext: string;
  maxOutputTokens: string;
  /** How hard the model thinks; empty leaves it to the model. */
  effort: ThinkingEffort | "";
  /** Settings only `config.json` offers (`thinking`, `thinkingBudget`), kept as they are for the same provider. */
  unshown?: Pick<ModelRef & { provider: "qwen" }, "thinking" | "thinkingBudget">;
};

/** The check commands as typed, one command line each, and the time limit in seconds. Empty means not set. */
export type CheckFields = {
  setup: string;
  build: string;
  test: string;
  timeoutSeconds: string;
  /** Draws the screens of a program with its own window to PNG files, for the design review. */
  pictures: string;
  /** The command that starts the web UI's dev server for the design review; empty for a static page or none. */
  previewCommand: string;
  /** The page the design review opens: a path in the project, or the dev server's URL. Empty means not set. */
  previewUrl: string;
};

/** The Settings dialog's fields, as typed. `parseSettingsForm` turns them into settings. */
export type SettingsForm = {
  mode: Mode;
  /** The conversation language; empty means LarkCode's own. */
  language: Language | "";
  depth: ProjectSettings["depth"];
  quizMode: QuizMode;
  /** The quiz pass mark, in percent. */
  passPercent: string;
  manualTestMode: ManualTestMode;
  targetMin: string;
  targetMax: string;
  boilerplateMax: string;
  models: Record<Role, ModelFields>;
  checks: CheckFields;
  /** Whether the models get LarkCode's built-in skills. */
  builtinSkills: boolean;
  /** Whether UI chunks are screenshotted, checked and reviewed. */
  designReview: boolean;
  /** Whether models that can use tools write chunks step by step. */
  chunkLoop: boolean;
  /** Whether a second model reads each chunk for bugs. */
  chunkReview: boolean;
};

/** A form field's key, such as `targetMin` or `models.planner.baseUrl`; `budget` is the budget as a whole. */
export type FieldErrors = Readonly<Record<string, string>>;

/** The result of `parseSettingsForm`: settings to save, or what to fix, by field. */
export type ParsedSettingsForm = { ok: true; settings: ProjectSettings } | { ok: false; errors: FieldErrors };

const EMPTY_MODEL: ModelFields = {
  provider: "",
  model: "",
  baseUrl: "",
  apiKeyEnv: "",
  maxContext: "",
  maxOutputTokens: "",
  effort: "",
};

/** The form's starting fields for `settings`. */
export function toSettingsForm(settings: ProjectSettings): SettingsForm {
  return {
    mode: settings.mode,
    language: settings.language ?? "",
    depth: settings.depth,
    quizMode: settings.quiz.mode,
    passPercent: String(Math.round(settings.quiz.passThreshold * 1000) / 10),
    manualTestMode: settings.manualTests.mode,
    targetMin: String(settings.budget.targetMin),
    targetMax: String(settings.budget.targetMax),
    boilerplateMax: String(settings.budget.boilerplateMax),
    models: {
      planner: toModelFields(settings.models.planner),
      chunker: toModelFields(settings.models.chunker),
      explainer: toModelFields(settings.models.explainer),
      reconciler: toModelFields(settings.models.reconciler),
      quizmaster: toModelFields(settings.models.quizmaster),
    },
    checks: toCheckFields(settings.checks),
    builtinSkills: settings.skills?.builtin !== false,
    designReview: settings.design?.review !== false,
    chunkLoop: chunkSettings(settings).loop,
    chunkReview: chunkSettings(settings).review,
  };
}

function toCheckFields(checks: Checks | undefined): CheckFields {
  const line = (command: readonly string[] | undefined) => (command ? formatCommandLine(command) : "");
  return {
    setup: line(checks?.setup),
    build: line(checks?.build),
    test: line(checks?.test),
    timeoutSeconds: checks?.timeoutMs === undefined ? "" : String(checks.timeoutMs / 1000),
    pictures: line(checks?.pictures),
    previewCommand: line(checks?.preview?.command),
    previewUrl: checks?.preview?.url ?? "",
  };
}

/**
 * `form` switched to `mode`, with that mode's preset depth, quiz mode and chunk size filled in (as `larkcode config
 * set mode` does), so the user sees what changes before saving. `custom` changes only the mode.
 */
export function withModePreset(form: SettingsForm, mode: Mode): SettingsForm {
  if (mode === "custom") return { ...form, mode };
  const preset = modePreset(mode);
  return {
    ...form,
    mode,
    depth: preset.depth,
    quizMode: preset.quizMode,
    targetMin: String(preset.budget.targetMin),
    targetMax: String(preset.budget.targetMax),
    boilerplateMax: String(preset.budget.boilerplateMax),
  };
}

/**
 * One role's model after its provider changes. An empty model name, or the old provider's default, becomes the new
 * provider's default, so picking a provider gives a model that works until the user types another.
 */
export function withProvider(fields: ModelFields, provider: ModelFields["provider"]): ModelFields {
  const oldDefault = isSetupProvider(fields.provider) ? DEFAULT_SETUP_MODELS[fields.provider] : undefined;
  const isUntouched = fields.model.trim() === "" || fields.model === oldDefault;
  const model = isUntouched ? (isSetupProvider(provider) ? DEFAULT_SETUP_MODELS[provider] : "") : fields.model;
  const { unshown: _old, ...kept } = fields;
  // What a ChatGPT plan model can't have; the dialog hides these fields for it, so they mustn't linger.
  if (provider === "chatgpt") return { ...kept, provider, model, baseUrl: "", apiKeyEnv: "", maxOutputTokens: "" };
  return { ...(provider === fields.provider ? fields : kept), provider, model };
}

/**
 * Every role on `provider`'s `model` (its default when empty), with no other options: as `larkcode models` does.
 * `region: "china"` fills in the provider's mainland-China endpoint as the base URL (`--region china`).
 */
export function modelsForEveryRole(
  provider: SetupProvider,
  model: string,
  region: Region = "global",
): Record<Role, ModelFields> {
  const baseUrl = region === "global" ? "" : (PROVIDER_ENDPOINTS[provider]?.[region] ?? "");
  const fields: ModelFields = {
    ...EMPTY_MODEL,
    provider,
    model: model.trim() || DEFAULT_SETUP_MODELS[provider],
    baseUrl,
  };
  return { planner: fields, chunker: fields, explainer: fields, reconciler: fields, quizmaster: fields };
}

/** True when both forms have the same fields, as typed. */
export function isSameForm(a: SettingsForm, b: SettingsForm): boolean {
  // Forms are plain records of text and switches, always built with their keys in the same order.
  return JSON.stringify(a) === JSON.stringify(b);
}

/** True when both forms' models have the same fields for every role. */
export function haveSameModels(a: Record<Role, ModelFields>, b: Record<Role, ModelFields>): boolean {
  const keys = ["provider", "model", "baseUrl", "apiKeyEnv", "maxContext", "maxOutputTokens", "effort"] as const;
  return RoleSchema.options.every((role) => keys.every((key) => a[role][key] === b[role][key]));
}

function isSetupProvider(provider: string): provider is SetupProvider {
  return SetupProviderSchema.safeParse(provider).success;
}

function toModelFields(ref: ModelRef | undefined): ModelFields {
  if (!ref) return EMPTY_MODEL;
  return {
    provider: ref.provider,
    model: ref.model,
    baseUrl: ref.baseUrl ?? "",
    apiKeyEnv: ref.apiKeyEnv ?? "",
    maxContext: ref.maxContext === undefined ? "" : String(ref.maxContext),
    maxOutputTokens: ref.maxOutputTokens === undefined ? "" : String(ref.maxOutputTokens),
    effort: ref.effort ?? "",
    ...unshownSettings(ref),
  };
}

function unshownSettings(ref: ModelRef): Pick<ModelFields, "unshown"> {
  const thinking = "thinking" in ref ? ref.thinking : undefined;
  const thinkingBudget = "thinkingBudget" in ref ? ref.thinkingBudget : undefined;
  if (thinking === undefined && thinkingBudget === undefined) return {};
  return {
    unshown: {
      ...(thinking === undefined ? {} : { thinking }),
      ...(thinkingBudget === undefined ? {} : { thinkingBudget }),
    },
  };
}

/** True when `value` is a provider kind (for the provider picker); the empty string means "not set". */
export function isProviderChoice(value: string): value is ProviderKind | "" {
  return value === "" || ProviderKindSchema.safeParse(value).success;
}

/**
 * Checks the form and builds the settings to save. Fields are checked here first so each problem reads plainly
 * next to its field; the schema then checks the rest (URLs, variable names, the budget's order).
 */
export function parseSettingsForm(form: SettingsForm): ParsedSettingsForm {
  const errors: Record<string, string> = {};
  const wholeNumber = (key: string, text: string): number | undefined => {
    const trimmed = text.trim();
    if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) {
      errors[key] = t`Enter a whole number above 0.`;
      return undefined;
    }
    return Number(trimmed);
  };
  const optionalWholeNumber = (key: string, text: string): number | undefined =>
    text.trim() === "" ? undefined : wholeNumber(key, text);

  const percentText = form.passPercent.trim();
  const percent = Number(percentText);
  if (percentText === "" || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    errors.passPercent = t`Enter a percentage from 0 to 100.`;
  }
  const targetMin = wholeNumber("targetMin", form.targetMin);
  const targetMax = wholeNumber("targetMax", form.targetMax);
  const boilerplateMax = wholeNumber("boilerplateMax", form.boilerplateMax);

  // Built loosely: the schema below checks each entry's shape.
  const models: Record<string, unknown> = {};
  for (const role of RoleSchema.options) {
    const fields = form.models[role];
    if (fields.provider === "") continue;
    const key = `models.${role}`;
    const model = fields.model.trim();
    const baseUrl = fields.baseUrl.trim();
    const apiKeyEnv = fields.apiKeyEnv.trim();
    if (model === "") errors[`${key}.model`] = t`Enter the model's name, or set the provider to Not set.`;
    if (fields.provider === "openai-compatible" && baseUrl === "") {
      errors[`${key}.baseUrl`] = t`An OpenAI-compatible server needs its base URL.`;
    }
    const maxContext = optionalWholeNumber(`${key}.maxContext`, fields.maxContext);
    const maxOutputTokens = optionalWholeNumber(`${key}.maxOutputTokens`, fields.maxOutputTokens);
    models[role] = {
      provider: fields.provider,
      model,
      ...(baseUrl === "" ? {} : { baseUrl }),
      ...(apiKeyEnv === "" ? {} : { apiKeyEnv }),
      ...(maxContext === undefined ? {} : { maxContext }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(fields.effort === "" ? {} : { effort: fields.effort }),
      ...fields.unshown,
    };
  }
  const checks = parseCheckFields(form.checks, errors);
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = ProjectSettingsSchema.safeParse({
    mode: form.mode,
    ...(form.language === "" ? {} : { language: form.language }),
    depth: form.depth,
    quiz: { mode: form.quizMode, passThreshold: percent / 100 },
    manualTests: { mode: form.manualTestMode },
    budget: { targetMin, targetMax, boilerplateMax },
    models,
    ...(checks === undefined ? {} : { checks }),
    skills: { builtin: form.builtinSkills },
    design: { review: form.designReview },
    chunks: { loop: form.chunkLoop, review: form.chunkReview },
  });
  if (parsed.success) return { ok: true, settings: parsed.data };
  for (const issue of parsed.error.issues) {
    const key = fieldKey(issue.path);
    errors[key] ??= budgetMessage(issue.message) ?? capitalise(issue.message);
  }
  return { ok: false, errors };
}

/** The check commands to save, or undefined when none is set; problems go into `errors` by field. */
function parseCheckFields(fields: CheckFields, errors: Record<string, string>): Checks | undefined {
  const checks: Checks = {};
  for (const name of ["setup", "build", "test", "pictures"] as const) {
    if (fields[name].trim() === "") continue;
    const parsed = parseCommandLine(fields[name]);
    if (parsed.ok) checks[name] = parsed.command;
    else errors[`checks.${name}`] = parsed.error;
  }
  const seconds = fields.timeoutSeconds.trim();
  if (seconds !== "") {
    const timeoutMs = Math.round(Number(seconds) * 1000);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) checks.timeoutMs = timeoutMs;
    else errors["checks.timeoutSeconds"] = t`Enter a number of seconds above 0.`;
  }
  const previewUrl = fields.previewUrl.trim();
  const previewCommand = fields.previewCommand.trim();
  if (previewCommand !== "" && previewUrl === "") {
    errors["checks.previewUrl"] = t`Enter the address the dev server serves, such as http://localhost:{port}/.`;
  } else if (previewUrl !== "") {
    const parsed = previewCommand === "" ? undefined : parseCommandLine(previewCommand);
    if (parsed?.ok === false) errors["checks.previewCommand"] = parsed.error;
    else checks.preview = { url: previewUrl, ...(parsed === undefined ? {} : { command: parsed.command }) };
  }
  return Object.keys(checks).length === 0 ? undefined : checks;
}

/** The budget's order rules, in the dialog's words. */
const BUDGET_MESSAGES: Readonly<Record<string, Message>> = {
  "targetMin must not exceed targetMax": msg("The smallest size can't be above the largest."),
  "targetMax must not exceed boilerplateMax": msg("The boilerplate limit can't be below the largest size."),
};

function budgetMessage(problem: string): string | undefined {
  const message = BUDGET_MESSAGES[problem];
  return message && textOf(message);
}

/** The form field an issue at `path` belongs to. */
function fieldKey(path: readonly PropertyKey[]): string {
  const [first, ...rest] = path.map(String);
  if (first === "budget") return rest[0] ?? "budget";
  if (first === "quiz") return "passPercent";
  if (first === "checks" && rest[0] === "timeoutMs") return "checks.timeoutSeconds";
  return [first, ...rest].join(".");
}

function capitalise(text: string): string {
  const message = text.charAt(0).toUpperCase() + text.slice(1);
  return message.endsWith(".") ? message : `${message}.`;
}
