import { z } from "zod";
import { assertNever } from "./assert.js";
import { HARNESS_FORMAT_VERSION } from "./common.js";

/** Starting preset: `learn` teaches and gates on quizzes, `pro` is terse, `custom` sets each option. */
export const ModeSchema = z.enum(["learn", "pro", "custom"]);
export type Mode = z.infer<typeof ModeSchema>;

/** How much the explainer says per chunk. */
export const DepthSchema = z.enum(["teach", "brief"]);
/** Whether quizzes are skipped, offered, or must be passed before the next chunk. */
export const QuizModeSchema = z.enum(["off", "optional", "gated"]);

/** The model roles; each can run on a different model. */
export const RoleSchema = z.enum(["planner", "chunker", "explainer", "reconciler", "quizmaster"]);
export type Role = z.infer<typeof RoleSchema>;

/** Which model a role runs on. API keys never live here: `.harness/` may be committed. */
export const ModelRefSchema = z.strictObject({
  provider: z.string().min(1),
  model: z.string().min(1),
});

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

/** `.harness/config.json`: mode, depth, quiz settings, budget and per-role models. */
export const ConfigSchema = z.strictObject({
  version: z.literal(HARNESS_FORMAT_VERSION),
  mode: ModeSchema,
  depth: DepthSchema,
  quiz: z.strictObject({
    mode: QuizModeSchema,
    passThreshold: z.number().min(0).max(1),
  }),
  budget: BudgetSchema,
  models: z.partialRecord(RoleSchema, ModelRefSchema),
});
export type Config = z.infer<typeof ConfigSchema>;

/** The settings each mode starts with (PLAN.md section 4). `custom` starts from the neutral defaults. */
export function defaultConfig(mode: Mode = "learn"): Config {
  const base: Config = {
    version: HARNESS_FORMAT_VERSION,
    mode,
    depth: "teach",
    quiz: { mode: "optional", passThreshold: 0.8 },
    budget: { targetMin: 30, targetMax: 70, boilerplateMax: 150 },
    models: {},
  };
  switch (mode) {
    case "learn":
      return {
        ...base,
        depth: "teach",
        quiz: { ...base.quiz, mode: "gated" },
        budget: { ...base.budget, targetMax: 50 },
      };
    case "pro":
      return {
        ...base,
        depth: "brief",
        quiz: { ...base.quiz, mode: "off" },
        budget: { ...base.budget, targetMin: 50 },
      };
    case "custom":
      return base;
    default:
      return assertNever(mode);
  }
}
