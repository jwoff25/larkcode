import type { ModelRef, ProviderKind, ThinkingEffort } from "@larkcode/schema";
import type { AiSdkProviderOptions } from "./ai-sdk.js";

/** The settings that have a model think less, from `AiSdkProviderOptions.quickOptions`. */
type QuickOptions = NonNullable<AiSdkProviderOptions["quickOptions"]>;

/**
 * How much Qwen may think, which otherwise reasons without bound: a long or looping chain of thought can stream for
 * half an hour before a chunk's JSON arrives. A role's `thinkingBudget` overrides it. 16k tokens of thinking took
 * minutes per call and mostly went on second-guessing ("wait, actually..."), so the default is 8k.
 */
export const QWEN_THINKING_BUDGET = 8_192;

/** How many tokens each thinking effort allows. Qwen is told the number; LarkCode counts it for the others. */
const EFFORT_BUDGETS: Readonly<Record<ThinkingEffort, number>> = {
  low: 2_048,
  medium: QWEN_THINKING_BUDGET,
  high: 16_384,
  max: 32_768,
};

/** Whose models pace their own thinking well: hurrying them or cutting them short only makes their answers worse. */
const SELF_PACED_PROVIDERS: ReadonlySet<ProviderKind> = new Set(["anthropic", "openai", "chatgpt", "google"]);

/** The same makers' models behind another server, such as `anthropic/claude-…` on OpenRouter. gpt-oss isn't one. */
const SELF_PACED_MODELS = /(?:^|\/)~?(?:claude-|gemini-|chatgpt-|gpt-(?!oss)|o\d)/i;

/** Whether `ref`'s model decides well for itself how long to think. */
export function isSelfPaced({ provider, model }: Pick<ModelRef, "provider" | "model">): boolean {
  return SELF_PACED_PROVIDERS.has(provider) || (provider === "openai-compatible" && SELF_PACED_MODELS.test(model));
}

/**
 * Makers whose models think as hard as they can unless told otherwise, and mostly can't stop altogether: cut short as
 * early as Qwen and DeepSeek, they would be stopped in the middle of useful work and have to think it through again.
 */
const DEEP_BY_DEFAULT: ReadonlySet<ProviderKind> = new Set(["kimi", "glm", "minimax", "openai-compatible"]);

/** How many tokens `ref`'s model may think: its own budget, or what its effort allows. */
export function thinkingBudgetOf(ref: ModelRef): number {
  const budget = "thinkingBudget" in ref ? ref.thinkingBudget : undefined;
  return budget ?? EFFORT_BUDGETS[ref.effort ?? (DEEP_BY_DEFAULT.has(ref.provider) ? "high" : "medium")];
}

/**
 * How far past its thinking budget a model gets before LarkCode stops it. Token counts of a stream are estimates, so
 * an API that keeps to the budget itself must never be cut short by this.
 */
const THINKING_MARGIN = 1.25;

/**
 * How much more a model may think for each token of its prompt. Stopping it costs the whole prompt again at full
 * price, and a thinking token costs about four of those, so the longer the prompt, the later it pays to stop. On real
 * chunks most steps that were stopped at the budget would have ended by themselves soon after.
 */
const THINKING_PER_PROMPT_TOKEN = 1 / 8;

/** However long the prompt, a model stops at this many times its budget: past it, it is going round in circles. */
const MAX_THINKING_MULTIPLE = 3;

/** How much of its budget a model may use before it is stopped when its prompt is cached. */
const CACHED_SHARE = 0.75;

/** The least a model may think before it is stopped, however full its context window. */
const MIN_THINKING = 1_000;

/** Whose API serves Qwen, which takes a thinking budget, next to other makers' models. */
const ALIBABA_PROVIDERS: ReadonlySet<ProviderKind> = new Set(["qwen", "alibaba-token-plan"]);

/**
 * Whether `ref`'s model was asked to think little in the way its API understands. It then ends its thoughts by itself,
 * and stopping it too would only break them off: LarkCode stops it no sooner than one that wasn't asked. Qwen isn't one,
 * as it is given a number of tokens instead.
 */
function isAskedForLess(ref: ModelRef): boolean {
  const isSetByHand = "thinkingBudget" in ref && ref.thinkingBudget !== undefined;
  const takesNumber = ALIBABA_PROVIDERS.has(ref.provider) && !ref.model.startsWith("deepseek");
  return ref.effort === "low" && !isSetByHand && !takesNumber;
}

/** The most `ref`'s model may think, whatever its prompt. A budget set by hand is kept to. */
export function maxThinkingOf(ref: ModelRef): number {
  const isSetByHand = "thinkingBudget" in ref && ref.thinkingBudget !== undefined;
  return Math.ceil(thinkingBudgetOf(ref) * (isSetByHand ? THINKING_MARGIN : MAX_THINKING_MULTIPLE));
}

/**
 * When LarkCode stops `ref`'s model thinking (see `AiSdkProviderOptions.thinkingLimit`); undefined for a model that
 * paces itself. In a small context window (`maxContext`) it stops earlier: its thoughts are sent back to it, and the
 * answer has to fit after them.
 */
export function thinkingLimitOf(ref: ModelRef, maxContext: number): AiSdkProviderOptions["thinkingLimit"] {
  if (isSelfPaced(ref)) return undefined;
  const isEffortEnough = isAskedForLess(ref);
  const budget = isEffortEnough ? EFFORT_BUDGETS.medium : thinkingBudgetOf(ref);
  const base = budget * THINKING_MARGIN;
  const most = isEffortEnough ? base : maxThinkingOf(ref);
  return (promptTokens, isCached) => {
    // A cached prompt costs little to send again, so there the model is told sooner that it is time to decide. Given
    // half its budget twice, it mostly used up both.
    const limit =
      isCached && !isEffortEnough
        ? Math.ceil(budget * CACHED_SHARE)
        : Math.min(most, Math.ceil(base + promptTokens * THINKING_PER_PROMPT_TOKEN));
    return Math.min(limit, Math.max(MIN_THINKING, Math.floor((maxContext - promptTokens) / 3)));
  };
}

/** Kimi K2.5 and K2.6 can stop thinking; the K2 models around them always think, with no setting for how much. */
const KIMI_WITH_SWITCH = /^kimi-k2\.[56](?!\d)/i;
const KIMI_WITHOUT_SETTING = /^(kimi-k2|moonshot-)/i;

/** How Kimi thinks least: K3 and later always reason, at a chosen effort. */
export function kimiQuickOptions({ model }: Pick<ModelRef, "model">): QuickOptions {
  if (KIMI_WITH_SWITCH.test(model)) return [{ moonshotai: { thinking: { type: "disabled" } } }];
  return KIMI_WITHOUT_SETTING.test(model) ? [] : [{ moonshotai: { reasoningEffort: "low" } }];
}

/** The GLM models that can stop thinking. From 5.3 on they can't, and refuse a request that asks them to. */
const GLM_WITH_SWITCH = /^glm-(4|5(\.[0-2])?(?![.\d]))/i;

/** How GLM thinks least. */
export function glmQuickOptions({ model }: Pick<ModelRef, "model">): QuickOptions {
  return [{ glm: GLM_WITH_SWITCH.test(model) ? { thinking: { type: "disabled" } } : { reasoningEffort: "low" } }];
}

/** How MiniMax thinks least: M3 can stop, and the others refuse to. */
export function minimaxQuickOptions({ model }: Pick<ModelRef, "model">): QuickOptions {
  return [{ minimax: /^minimax-m3$/i.test(model) ? { thinking: { type: "disabled" } } : { reasoningEffort: "low" } }];
}

/**
 * How a model on Ollama or a server LarkCode doesn't know thinks least. `none` is what Ollama and vLLM document; a
 * model that can't stop may refuse it, and gets the least effort instead.
 */
export function serverQuickOptions({ provider, baseUrl }: Pick<ModelRef, "provider" | "baseUrl">): QuickOptions {
  const isOpenRouter = baseUrl !== undefined && new URL(baseUrl).hostname.endsWith("openrouter.ai");
  return ["none", "low"].map((effort) => ({
    [provider === "ollama" ? "ollama" : "openaiCompatible"]: isOpenRouter
      ? { reasoning: { effort } }
      : { reasoningEffort: effort },
  }));
}
