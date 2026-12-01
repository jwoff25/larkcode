import {
  type ManualTestMode,
  type ModelRef,
  type ProjectSettings,
  ProjectSettingsSchema,
  type ProviderKind,
  ProviderKindSchema,
  type QuizMode,
  type Role,
  RoleSchema,
} from "@stepwise/schema";

/** One role's model as the Settings dialog edits it: every field as typed. An empty provider means "not set". */
export type ModelFields = {
  provider: ProviderKind | "";
  model: string;
  baseUrl: string;
  apiKeyEnv: string;
  maxContext: string;
  maxOutputTokens: string;
};

/** The Settings dialog's fields, as typed. `parseSettingsForm` turns them into settings. */
export type SettingsForm = {
  depth: ProjectSettings["depth"];
  quizMode: QuizMode;
  /** The quiz pass mark, in percent. */
  passPercent: string;
  manualTestMode: ManualTestMode;
  targetMin: string;
  targetMax: string;
  boilerplateMax: string;
  models: Record<Role, ModelFields>;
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
};

/** The form's starting fields for `settings`. */
export function toSettingsForm(settings: ProjectSettings): SettingsForm {
  return {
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
  };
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
      errors[key] = "Enter a whole number above 0.";
      return undefined;
    }
    return Number(trimmed);
  };
  const optionalWholeNumber = (key: string, text: string): number | undefined =>
    text.trim() === "" ? undefined : wholeNumber(key, text);

  const percentText = form.passPercent.trim();
  const percent = Number(percentText);
  if (percentText === "" || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    errors.passPercent = "Enter a percentage from 0 to 100.";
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
    if (model === "") errors[`${key}.model`] = "Enter the model's name, or set the provider to Not set.";
    if (fields.provider === "openai-compatible" && baseUrl === "") {
      errors[`${key}.baseUrl`] = "An OpenAI-compatible server needs its base URL.";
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
    };
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = ProjectSettingsSchema.safeParse({
    depth: form.depth,
    quiz: { mode: form.quizMode, passThreshold: percent / 100 },
    manualTests: { mode: form.manualTestMode },
    budget: { targetMin, targetMax, boilerplateMax },
    models,
  });
  if (parsed.success) return { ok: true, settings: parsed.data };
  for (const issue of parsed.error.issues) {
    const key = fieldKey(issue.path);
    errors[key] ??= BUDGET_MESSAGES[issue.message] ?? capitalise(issue.message);
  }
  return { ok: false, errors };
}

/** The budget's order rules, in the dialog's words. */
const BUDGET_MESSAGES: Readonly<Record<string, string>> = {
  "targetMin must not exceed targetMax": "The smallest size can't be above the largest.",
  "targetMax must not exceed boilerplateMax": "The boilerplate limit can't be below the largest size.",
};

/** The form field an issue at `path` belongs to. */
function fieldKey(path: readonly PropertyKey[]): string {
  const [first, ...rest] = path.map(String);
  if (first === "budget") return rest[0] ?? "budget";
  if (first === "quiz") return "passPercent";
  return [first, ...rest].join(".");
}

function capitalise(text: string): string {
  const message = text.charAt(0).toUpperCase() + text.slice(1);
  return message.endsWith(".") ? message : `${message}.`;
}
