import type { TokenUsage } from "@stepwise/providers";
import { type Config, type ModelRef, type Role, RoleSchema } from "@stepwise/schema";
import { z } from "zod";
import { StepwiseError } from "./errors.js";
import { createProviderOrExplain, type RolePrompt, type RoleProviderOptions, runRole } from "./roles.js";

/** What the model-check prompt must return: a short, chunk-plan-shaped breakdown of a small request. */
export const ModelCheckOutputSchema = z.strictObject({
  steps: z
    .array(
      z.strictObject({
        title: z.string().min(1).max(100),
        intent: z.string().min(1),
        kind: z.enum(["code", "test"]),
        estLines: z.int().min(1).max(200),
      }),
    )
    .min(2)
    .max(6),
});
export type ModelCheckOutput = z.infer<typeof ModelCheckOutputSchema>;

/** The fixed request the model check plans. Small, so the check is cheap on every provider. */
export const MODEL_CHECK_REQUEST = "Write a function that reverses the order of words in a sentence, with unit tests.";

/**
 * A small planner-style prompt that exercises structured output (nested objects, enums, integer ranges). Running the
 * same prompt on each configured model shows whether that model can drive LarkCode's roles.
 */
export const modelCheckPrompt: RolePrompt<{ request: string }, ModelCheckOutput> = {
  role: "planner",
  name: "model_check",
  system:
    "You are the planner in LarkCode, a coding harness that delivers code to a human in small, reviewed steps. " +
    "Break the user's request into 2 to 6 ordered implementation steps. Each step has a short title, a one-sentence " +
    'intent, a kind ("code" or "test"), and an estimate of the lines it changes (estLines, 1 to 200).',
  schema: ModelCheckOutputSchema,
  render: ({ request }) => [{ role: "user", content: `Request: ${request}` }],
};

/** One model to check, and the roles the config assigns to it. */
export interface ModelCheckTarget {
  ref: ModelRef;
  roles: Role[];
}

/** The outcome of checking one model. Failures are data here, so one bad model doesn't hide the others' results. */
export type ModelCheckResult = ModelCheckTarget &
  (
    | { ok: true; attempts: number; stepCount: number; usage: TokenUsage; warnings: string[] }
    | { ok: false; error: string }
  );

/** The distinct models in a config, each with the roles that use it, in role order. */
export function modelCheckTargets(config: Config): ModelCheckTarget[] {
  const byRef = new Map<string, ModelCheckTarget>();
  for (const role of RoleSchema.options) {
    const ref = config.models[role];
    if (!ref) continue;
    const key = refKey(ref);
    const existing = byRef.get(key);
    if (existing) existing.roles.push(role);
    else byRef.set(key, { ref, roles: [role] });
  }
  return [...byRef.values()];
}

/** Options for `checkModels`: where API keys come from, plus test seams. */
export interface CheckModelsOptions extends RoleProviderOptions {
  signal?: AbortSignal;
}

/**
 * Runs the model-check prompt on each target in parallel and reports which models returned schema-valid output.
 * User-actionable failures (missing key, API error, invalid output) become `ok: false` results; bugs still throw.
 */
export function checkModels(
  targets: readonly ModelCheckTarget[],
  options: CheckModelsOptions,
): Promise<ModelCheckResult[]> {
  return Promise.all(targets.map((target) => checkModel(target, options)));
}

async function checkModel(target: ModelCheckTarget, options: CheckModelsOptions): Promise<ModelCheckResult> {
  try {
    const provider = createProviderOrExplain(target.ref, options);
    const result = await runRole(
      provider,
      modelCheckPrompt,
      { request: MODEL_CHECK_REQUEST },
      { signal: options.signal },
    );
    return {
      ...target,
      ok: true,
      attempts: result.attempts,
      stepCount: result.value.steps.length,
      usage: result.usage,
      warnings: result.warnings,
    };
  } catch (err) {
    if (err instanceof StepwiseError) return { ...target, ok: false, error: err.message };
    throw err;
  }
}

function refKey(ref: ModelRef): string {
  return JSON.stringify(Object.entries(ref).sort(([a], [b]) => a.localeCompare(b)));
}
