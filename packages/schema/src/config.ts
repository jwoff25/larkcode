import { LANGUAGES, type Message, msg } from "@larkcode/i18n";
import { z } from "zod";
import { ChunkingSchema } from "./answer-key.js";
import { assertNever } from "./assert.js";
import { HARNESS_FORMAT_VERSION } from "./common.js";
import { LayoutSettingSchema } from "./layout.js";

/** Starting preset: `learn` teaches and gates on quizzes, `pro` is terse, `custom` sets each option. */
export const ModeSchema = z.enum(["learn", "pro", "custom"]);
export type Mode = z.infer<typeof ModeSchema>;

/** What the user reads for a mode. */
export const MODE_LABELS: Readonly<Record<Mode, Message>> = {
  learn: msg("learn"),
  pro: msg("pro"),
  custom: msg("custom"),
};

/** How much the explainer says per chunk. */
export const DepthSchema = z.enum(["teach", "brief"]);
/** Whether quizzes are skipped, offered, or must be passed before the next chunk. */
export const QuizModeSchema = z.enum(["off", "optional", "gated"]);
export type QuizMode = z.infer<typeof QuizModeSchema>;

/** Whether manual tests are skipped, offered, or must all be checked off before the chunk can be approved. */
export const ManualTestModeSchema = z.enum(["off", "optional", "gated"]);
export type ManualTestMode = z.infer<typeof ManualTestModeSchema>;

/** The model roles; each can run on a different model. */
export const RoleSchema = z.enum(["planner", "chunker", "explainer", "reconciler", "quizmaster"]);
export type Role = z.infer<typeof RoleSchema>;

/** What the user reads for a role; its settings are named by the role itself. */
export const ROLE_LABELS: Readonly<Record<Role, Message>> = {
  planner: msg("planner"),
  chunker: msg("chunker"),
  explainer: msg("explainer"),
  reconciler: msg("reconciler"),
  quizmaster: msg("quizmaster"),
};

/**
 * The model APIs LarkCode can talk to. `deepseek`, `qwen` (Alibaba Cloud Model Studio), `kimi` (Moonshot AI), `glm`
 * (Z.ai / Zhipu) and `minimax` are the Chinese model makers' own APIs; `alibaba-token-plan` is Model Studio's Token
 * Plan subscription, which has its own endpoint and keys. `ollama` is a local Ollama server (default
 * `http://localhost:11434/v1`); `chatgpt` is OpenAI's models on the user's own ChatGPT plan (the one Codex uses), signed in to
 * rather than given a key; `openai-compatible` covers LM Studio, vLLM, OpenRouter and any other server with an
 * OpenAI-style API.
 */
export const ProviderKindSchema = z.enum([
  "anthropic",
  "openai",
  "chatgpt",
  "google",
  "deepseek",
  "qwen",
  "alibaba-token-plan",
  "kimi",
  "glm",
  "minimax",
  "ollama",
  "openai-compatible",
]);
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

/**
 * The providers LarkCode can set a project up with in one step: each has a default model and needs nothing but an
 * API key (or a ChatGPT sign-in, or, for Ollama, a local server). `openai-compatible` needs an endpoint, so it is configured by hand.
 */
export const SetupProviderSchema = z.enum([
  "anthropic",
  "openai",
  "chatgpt",
  "google",
  "deepseek",
  "qwen",
  "alibaba-token-plan",
  "kimi",
  "glm",
  "minimax",
  "ollama",
]);
export type SetupProvider = z.infer<typeof SetupProviderSchema>;

/**
 * The model each setup provider starts with, for every role. Chosen to be capable enough for the planner and known
 * to the bundled SDK (so its output limit is right); change them per project in Settings or `config.json`.
 */
export const DEFAULT_SETUP_MODELS: Readonly<Record<SetupProvider, string>> = {
  anthropic: "claude-sonnet-5-5",
  openai: "gpt-5.5",
  // OpenAI's pick for everyday coding in Codex; the plan's own list is in the app and "larkcode chatgpt models".
  chatgpt: "gpt-6.2-sol",
  google: "gemini-3.5-flash",
  deepseek: "deepseek-v4-pro",
  qwen: "qwen3.8-max",
  "alibaba-token-plan": "qwen3.8-max",
  kimi: "kimi-k3.1-pro",
  glm: "glm-5.4",
  minimax: "MiniMax-M3",
  ollama: "qwen3",
};

/** The variable each provider reads its API key from unless `apiKeyEnv` names another one. */
export const DEFAULT_API_KEY_ENV: Readonly<Record<ProviderKind, string | undefined>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  // Signed in to with a ChatGPT account, so there is no key.
  chatgpt: undefined,
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  qwen: "DASHSCOPE_API_KEY",
  // Token Plan keys (sk-sp-…) only work on the plan's endpoint, and pay-as-you-go keys only on the others.
  "alibaba-token-plan": "ALIBABA_TOKEN_PLAN_API_KEY",
  kimi: "MOONSHOT_API_KEY",
  glm: "ZAI_API_KEY",
  minimax: "MINIMAX_API_KEY",
  // Local servers need no key, so there is no default; `apiKeyEnv` adds one (for a remote Ollama behind a proxy).
  ollama: undefined,
  "openai-compatible": undefined,
};

/** Where a provider's API is hosted: `global` is its international service, `china` its mainland-China one. */
export const RegionSchema = z.enum(["global", "china"]);
export type Region = z.infer<typeof RegionSchema>;

/**
 * Each provider's own API endpoints, by region, from the providers' documentation. A provider without one here uses
 * its SDK's default (or, for Ollama, localhost) and has no choice of region. The `global` endpoint is also what a
 * model without `baseUrl` uses. Accounts and keys are separate per region: a key from one fails on the other.
 */
export const PROVIDER_ENDPOINTS: Readonly<
  Partial<Record<ProviderKind, Readonly<{ global: string } & Partial<Record<Region, string>>>>>
> = {
  qwen: {
    global: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    china: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  },
  // The Personal edition's endpoint (Singapore). The Team edition (Beijing) shows its own in the console.
  "alibaba-token-plan": { global: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1" },
  kimi: { global: "https://api.moonshot.ai/v1", china: "https://api.moonshot.cn/v1" },
  glm: { global: "https://api.z.ai/api/paas/v4", china: "https://open.bigmodel.cn/api/paas/v4" },
  minimax: { global: "https://api.minimax.io/v1", china: "https://api.minimax.cn/v1" },
};

/** The providers whose API is offered in more than one region. */
export function providerRegions(provider: ProviderKind): Region[] {
  const endpoints = PROVIDER_ENDPOINTS[provider];
  return endpoints ? RegionSchema.options.filter((region) => endpoints[region] !== undefined) : [];
}

/**
 * Whether `baseUrl` is one of `provider`'s own regional endpoints (ignoring a trailing slash and letter case), so a
 * key sent there goes to the provider itself rather than to a server a project chose.
 */
export function isProviderEndpoint(provider: ProviderKind, baseUrl: string): boolean {
  const wanted = normaliseEndpoint(baseUrl);
  return Object.values(PROVIDER_ENDPOINTS[provider] ?? {}).some((url) => normaliseEndpoint(url) === wanted);
}

function normaliseEndpoint(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

/** Name of the environment variable that holds an API key, such as `ANTHROPIC_API_KEY`. */
export const EnvVarNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be an environment variable name");

/** An API endpoint. Credentials in the URL are refused: they belong in the variable `apiKeyEnv` names. */
const BaseUrlSchema = z.url().refine((url) => {
  // zod runs this even after z.url() has refused the text, and `new URL` would throw on it.
  if (!URL.canParse(url)) return true;
  const { username, password } = new URL(url);
  return username === "" && password === "";
}, "must not contain a username or password; put the key in an environment variable and name it with apiKeyEnv");

/** How hard a model thinks before it answers, from quickest to most thorough. */
export const ThinkingEffortSchema = z.enum(["low", "medium", "high", "max"]);
export type ThinkingEffort = z.infer<typeof ThinkingEffortSchema>;

const modelRefFields = {
  model: z.string().min(1),
  /** Reads the API key from this variable instead of the provider's default one. The key itself is never stored. */
  apiKeyEnv: EnvVarNameSchema.optional(),
  /** Overrides the provider's default context window, in tokens. */
  maxContext: z.int().positive().optional(),
  /**
   * Output limit per reply, in tokens. Unset uses the SDK's default for the model; for Claude models the SDK doesn't
   * recognise that default is 4,096, which is too small for long outputs.
   */
  maxOutputTokens: z.int().positive().optional(),
  /**
   * How hard the role's model thinks before it answers. Unset leaves it to the model, except that Qwen's budget is
   * capped, and models that don't pace their own thinking think as little as they can in the explainer and quizmaster
   * roles. Each provider gets it in its own
   * terms; a server LarkCode doesn't know may refuse it.
   */
  effort: ThinkingEffortSchema.optional(),
};

/** For models whose thinking can be switched off, or at least down to its lowest. */
const thinkingFields = {
  /**
   * Whether the model thinks before it answers. Unset: it does, except in the explainer and quizmaster roles, which
   * write prose and questions and spend most of their thinking tokens rereading what they already have.
   */
  thinking: z.boolean().optional(),
};

/** Settings only Qwen's thinking models have. */
const qwenFields = {
  ...thinkingFields,
  /**
   * The most tokens the model may think before it answers. Unset uses LarkCode's default (`QWEN_THINKING_BUDGET` in
   * `@larkcode/providers`); raise it for a role that needs deeper reasoning, lower it for speed.
   */
  thinkingBudget: z.int().positive().optional(),
};

/**
 * What a ChatGPT plan model can't have. The sign-in only ever goes to OpenAI, so a project's config can't name another
 * server for it, and OpenAI refuses an output limit on plan requests.
 */
const chatGptFields = {
  baseUrl: z.never("a ChatGPT plan model always uses OpenAI's own endpoint; remove baseUrl").optional(),
  apiKeyEnv: z.never("a ChatGPT plan model uses your ChatGPT sign-in, not a key; remove apiKeyEnv").optional(),
  maxOutputTokens: z.never("OpenAI takes no output limit on ChatGPT plan models; remove maxOutputTokens").optional(),
};

/**
 * Which model a role runs on, and how to reach it. API keys never live here: the config is copied into checkpoints, so
 * only the name of the variable that holds the key is stored. `openai-compatible` has no default endpoint, so it needs
 * `baseUrl`; the others have one and accept `baseUrl` to point at a proxy or another host.
 */
export const ModelRefSchema = z.discriminatedUnion("provider", [
  z.strictObject({ provider: z.literal("anthropic"), baseUrl: BaseUrlSchema.optional(), ...modelRefFields }),
  z.strictObject({ provider: z.literal("openai"), baseUrl: BaseUrlSchema.optional(), ...modelRefFields }),
  z.strictObject({ provider: z.literal("chatgpt"), ...modelRefFields, ...chatGptFields }),
  z.strictObject({ provider: z.literal("google"), baseUrl: BaseUrlSchema.optional(), ...modelRefFields }),
  z.strictObject({
    provider: z.literal("deepseek"),
    baseUrl: BaseUrlSchema.optional(),
    ...modelRefFields,
    ...thinkingFields,
  }),
  z.strictObject({ provider: z.literal("qwen"), baseUrl: BaseUrlSchema.optional(), ...modelRefFields, ...qwenFields }),
  z.strictObject({
    provider: z.literal("alibaba-token-plan"),
    baseUrl: BaseUrlSchema.optional(),
    ...modelRefFields,
    ...qwenFields,
  }),
  z.strictObject({
    provider: z.literal("kimi"),
    baseUrl: BaseUrlSchema.optional(),
    ...modelRefFields,
    ...thinkingFields,
  }),
  z.strictObject({
    provider: z.literal("glm"),
    baseUrl: BaseUrlSchema.optional(),
    ...modelRefFields,
    ...thinkingFields,
  }),
  z.strictObject({
    provider: z.literal("minimax"),
    baseUrl: BaseUrlSchema.optional(),
    ...modelRefFields,
    ...thinkingFields,
  }),
  z.strictObject({
    provider: z.literal("ollama"),
    baseUrl: BaseUrlSchema.optional(),
    ...modelRefFields,
    ...thinkingFields,
  }),
  z.strictObject({
    provider: z.literal("openai-compatible"),
    baseUrl: BaseUrlSchema,
    ...modelRefFields,
    ...thinkingFields,
  }),
]);
export type ModelRef = z.infer<typeof ModelRefSchema>;

/**
 * Every role on `provider`'s `model` (its default model unless given): what a one-step setup writes. `region: "china"`
 * points the models at the provider's mainland-China endpoint; `global` (the default) leaves `baseUrl` unset.
 * @throws Error when `provider` has no endpoint in `region`.
 */
export function modelsForProvider(
  provider: SetupProvider,
  model: string = DEFAULT_SETUP_MODELS[provider],
  region: Region = "global",
): Models {
  const baseUrl = region === "global" ? undefined : PROVIDER_ENDPOINTS[provider]?.[region];
  if (region !== "global" && baseUrl === undefined) throw new Error(`${provider} has no ${region} endpoint`);
  const ref = ModelRefSchema.parse({ provider, model, ...(baseUrl === undefined ? {} : { baseUrl }) });
  return Object.fromEntries(RoleSchema.options.map((role) => [role, ref]));
}

/** The model for each role, as in `config.json`'s `models`. A role without one can't run. */
export const ModelsSchema = z.partialRecord(RoleSchema, ModelRefSchema);
export type Models = z.infer<typeof ModelsSchema>;

/** A language LarkCode can show its text in, and ask the models to write in. */
export const LanguageSchema = z.enum(LANGUAGES);

/** Changed-line budget per chunk; boilerplate chunks may go up to `boilerplateMax`. */
export const BudgetSchema = z
  .strictObject({
    targetMin: z.int().positive(),
    targetMax: z.int().positive(),
    boilerplateMax: z.int().positive(),
  })
  .refine((b) => b.targetMin <= b.targetMax, "targetMin must not exceed targetMax")
  .refine((b) => b.targetMax <= b.boilerplateMax, "targetMax must not exceed boilerplateMax");
export type Budget = z.infer<typeof BudgetSchema>;

/** A program and its arguments, run without a shell, such as `["npm", "test"]`. */
export const CommandSchema = z.array(z.string().min(1)).min(1);
export type Command = z.infer<typeof CommandSchema>;

/** The placeholder in a preview command and URL that LarkCode replaces with a free port. */
export const PREVIEW_PORT_PLACEHOLDER = "{port}";

/**
 * How to open a web UI so LarkCode can screenshot and check it: a page in the project (`url` is a path such as
 * `index.html`), or a dev server (`command` starts it, and `url` is where it serves, such as
 * `http://localhost:{port}/`). `{port}` in either is replaced with a free port.
 */
export const PreviewSchema = z.strictObject({
  /** Starts a dev server, such as `["npx", "vite", "--port", "{port}", "--strictPort"]`. Absent for a static page. */
  command: CommandSchema.optional(),
  /** The page to open: an http(s) URL when `command` is set, otherwise a file path in the project. */
  url: z.string().trim().min(1).max(500),
});
export type Preview = z.infer<typeof PreviewSchema>;

/** The environment variable that tells the pictures command (`checks.pictures`) which folder to write to. */
export const PICTURES_FOLDER_VARIABLE = "LARKCODE_PICTURES";

/** The project's own commands, as the planner proposed them in the spec. Each is optional. */
export const CheckCommandsSchema = z.strictObject({
  /** Installs dependencies in a fresh copy of the project, such as `["npm", "install"]`. */
  setup: CommandSchema.optional(),
  /** Compiles or type-checks the project. Every chunk must leave this passing. */
  build: CommandSchema.optional(),
  /** Runs the tests. The answer key must pass them. */
  test: CommandSchema.optional(),
  /** Opens the web UI for the design review (see `PreviewSchema`). Absent for work without a web UI. */
  preview: PreviewSchema.optional(),
  /**
   * Draws the screens of a program that opens its own window, such as a game or a native app, without opening one: one
   * PNG file per screen, in the folder `LARKCODE_PICTURES` names. The design review looks at those.
   */
  pictures: CommandSchema.optional(),
});
export type CheckCommands = z.infer<typeof CheckCommandsSchema>;

/** How core checks the answer key and the plan: the commands plus a per-command time limit. */
export const ChecksSchema = CheckCommandsSchema.extend({
  /** Time limit for each command, in milliseconds. */
  timeoutMs: z.int().positive().optional(),
});
export type Checks = z.infer<typeof ChecksSchema>;

/** The `skills` settings: whether the models get LarkCode's built-in skills. */
export const SkillSettingsSchema = z.strictObject({ builtin: z.boolean() });
export type SkillSettings = z.infer<typeof SkillSettingsSchema>;

/** Whether LarkCode's built-in skills are on for `config`: they are unless turned off. */
export function builtinSkillsOn(config: Pick<Config, "skills">): boolean {
  return config.skills?.builtin ?? true;
}

/** The `design` settings: whether each chunk that changes a web UI is screenshotted, checked and reviewed. */
export const DesignSettingsSchema = z.strictObject({ review: z.boolean() });
export type DesignSettings = z.infer<typeof DesignSettingsSchema>;

/** Whether the design review is on for `config`: it is unless turned off. */
export function designReviewOn(config: Pick<Config, "design">): boolean {
  return config.design?.review ?? true;
}

/** The `chunks` settings: how the model writes each chunk, and whether a second look follows. */
export const ChunkSettingsSchema = z.strictObject({
  /** Models that can use tools work on a chunk step by step, running the checks as they go, instead of in one reply. */
  loop: z.boolean(),
  /** The planner's model reads each finished chunk for bugs and missed requirements before the user sees it. */
  review: z.boolean(),
  /**
   * A chunk written step by step starts with only the designs it needs and looks the rest up, and what its reviews find
   * is fixed in the same conversation. Absent means on.
   */
  lean: z.boolean().optional(),
});
export type ChunkSettings = z.infer<typeof ChunkSettingsSchema>;

/** The chunk settings of `config`: each is on unless turned off. */
export function chunkSettings(config: { chunks?: ChunkSettings }): Required<ChunkSettings> {
  return { loop: true, review: true, lean: true, ...config.chunks };
}

/** `config.json`: mode, depth, quiz and manual test settings, budget and per-role models. */
export const ConfigSchema = z.strictObject({
  version: z.literal(HARNESS_FORMAT_VERSION),
  mode: ModeSchema,
  depth: DepthSchema,
  quiz: z.strictObject({
    mode: QuizModeSchema,
    passThreshold: z.number().min(0).max(1),
  }),
  /**
   * Manual tests: after a chunk (and its quiz), the explainer suggests checks to do by hand. Absent means off, so
   * projects made before manual tests existed keep working.
   */
  manualTests: z.strictObject({ mode: ManualTestModeSchema }).optional(),
  budget: BudgetSchema,
  /**
   * The conversation language: what the models answer in, and write the plans, explanations and code comments in. Absent
   * means the language LarkCode itself is shown in.
   */
  language: LanguageSchema.optional(),
  models: ModelsSchema,
  /** Absent until the planner writes a spec. */
  checks: ChecksSchema.optional(),
  /** The desktop app's panel layout for this project. Absent means the preset that matches `mode`. */
  layout: LayoutSettingSchema.optional(),
  /**
   * How the next plan's code is written (see `ChunkingSchema`). Absent means just in time: the plan lists what each
   * chunk adds, and each chunk's code is written against the real project when the user reaches it.
   */
  chunking: ChunkingSchema.optional(),
  /** Skills: `builtin` turns LarkCode's built-in skills on or off. Absent means on. */
  skills: SkillSettingsSchema.optional(),
  /** Design review: `review` turns the screenshot, checks and review of UI chunks on or off. Absent means on. */
  design: DesignSettingsSchema.optional(),
  /** How chunks are written and reviewed. Absent means both of its settings are on. */
  chunks: ChunkSettingsSchema.optional(),
});
export type Config = z.infer<typeof ConfigSchema>;

/**
 * The settings a user tunes in the desktop app's Settings dialog or with `larkcode config`: the mode, explanation
 * depth, quiz and manual test modes, the chunk line budget, the model for each role and the check commands. Only the
 * layout (which the desktop app saves itself) is left as it is when they are saved.
 */
export const ProjectSettingsSchema = z.strictObject({
  mode: ModeSchema,
  depth: DepthSchema,
  quiz: ConfigSchema.shape.quiz,
  manualTests: z.strictObject({ mode: ManualTestModeSchema }),
  budget: BudgetSchema,
  /** The conversation language. Absent means the language LarkCode itself is shown in. */
  language: ConfigSchema.shape.language,
  models: ConfigSchema.shape.models,
  /** Absent means none are set, as before the planner writes a spec. */
  checks: ChecksSchema.optional(),
  /** Absent keeps the config's own (built-in skills on unless turned off). */
  skills: SkillSettingsSchema.optional(),
  /** Absent keeps the config's own (design review on unless turned off). */
  design: DesignSettingsSchema.optional(),
  /** Absent keeps the config's own (both on unless turned off). */
  chunks: ChunkSettingsSchema.optional(),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

/** The settings view of `config`. */
export function projectSettings(config: Config): ProjectSettings {
  return {
    mode: config.mode,
    depth: config.depth,
    quiz: config.quiz,
    manualTests: { mode: manualTestMode(config) },
    budget: config.budget,
    ...(config.language === undefined ? {} : { language: config.language }),
    models: config.models,
    ...(config.checks === undefined ? {} : { checks: config.checks }),
    skills: { builtin: builtinSkillsOn(config) },
    design: { review: designReviewOn(config) },
    chunks: chunkSettings(config),
  };
}

/**
 * `config` with `settings` in place of its own; the layout is kept. Settings without checks or a
 * conversation language remove them; settings without `skills`, `design` or `chunks` keep the config's. These are only written down when something in them is
 * turned off, since on is the default. Chunk settings that don't mention the lean start keep the config's.
 */
export function withProjectSettings(config: Config, settings: ProjectSettings): Config {
  const {
    checks: _oldChecks,
    language: _oldLanguage,
    skills: oldSkills,
    design: oldDesign,
    chunks: oldChunks,
    ...rest
  } = config;
  const { skills = oldSkills, design = oldDesign, chunks = oldChunks, ...others } = settings;
  return {
    ...rest,
    ...others,
    ...(skills?.builtin === false ? { skills: { builtin: false } } : {}),
    ...(design?.review === false ? { design: { review: false } } : {}),
    ...savedChunkSettings(chunks, oldChunks),
  };
}

/** The `chunks` part of a config with `chunks` set: nothing when it only says what is the default. */
function savedChunkSettings(chunks: ChunkSettings | undefined, old: ChunkSettings | undefined): Pick<Config, "chunks"> {
  if (chunks === undefined) return {};
  const { loop, review, lean = old?.lean ?? true } = chunks;
  return loop && review && lean ? {} : { chunks: { loop, review, ...(lean ? {} : { lean }) } };
}

/**
 * `settings` switched to `mode`, with that mode's preset depth, quiz mode and chunk size (PLAN.md section 4). The
 * pass mark, manual tests, models and checks are kept; `custom` keeps everything and only changes the mode.
 */
export function applyModePreset(settings: ProjectSettings, mode: Mode): ProjectSettings {
  if (mode === "custom") return { ...settings, mode };
  const preset = modePreset(mode);
  return {
    ...settings,
    mode,
    depth: preset.depth,
    quiz: { ...settings.quiz, mode: preset.quizMode },
    budget: preset.budget,
  };
}

/** What choosing a mode sets: its depth, quiz mode and chunk size. `custom` has no preset. */
export interface ModePreset {
  depth: Config["depth"];
  quizMode: QuizMode;
  budget: Budget;
}

/** The depth, quiz mode and chunk size that `mode` starts with. */
export function modePreset(mode: Exclude<Mode, "custom">): ModePreset {
  const config = defaultConfig(mode);
  return { depth: config.depth, quizMode: config.quiz.mode, budget: config.budget };
}

/** The project's manual test mode; a config without the setting has them off. */
export function manualTestMode(config: Pick<Config, "manualTests">): ManualTestMode {
  return config.manualTests?.mode ?? "off";
}

/** The settings each mode starts with (PLAN.md section 4). `custom` starts from the neutral defaults. */
export function defaultConfig(mode: Mode = "learn"): Config {
  const base: Config = {
    version: HARNESS_FORMAT_VERSION,
    mode,
    depth: "teach",
    quiz: { mode: "optional", passThreshold: 0.8 },
    manualTests: { mode: "off" },
    budget: { targetMin: 100, targetMax: 200, boilerplateMax: 300 },
    models: {},
  };
  switch (mode) {
    case "learn":
      return {
        ...base,
        depth: "teach",
        quiz: { ...base.quiz, mode: "gated" },
      };
    case "pro":
      return {
        ...base,
        depth: "brief",
        quiz: { ...base.quiz, mode: "off" },
        budget: { ...base.budget, targetMin: 150 },
      };
    case "custom":
      return base;
    default:
      return assertNever(mode);
  }
}
