import { z } from "zod";
import { ChunkIdSchema, GitShaSchema } from "./common.js";

/** One choice of a quiz question. */
export const QuizChoiceSchema = z.strictObject({
  /** The choice as the user reads it. */
  text: z.string().min(1),
  /** Why this choice is right or wrong, shown after grading to a user who picked it. */
  why: z.string().min(1),
});
export type QuizChoice = z.infer<typeof QuizChoiceSchema>;

/**
 * One quiz question. Every question is multiple choice, written with its answer and the reasons for every choice,
 * so answers are graded by code with no model call.
 */
export const QuizQuestionSchema = z.strictObject({
  kind: z.literal("multiple-choice"),
  /** The question as the user reads it. */
  prompt: z.string().min(1),
  /** What the question checks, in a few words. A missed concept is explained again before the next round. */
  concept: z.string().min(1),
  /** A snippet the question is about, such as code to predict the output of or an excerpt with a bug; or null. */
  code: z.string().min(1).nullable(),
  choices: z.array(QuizChoiceSchema).min(2).max(6),
  /** 0-based index of the right choice. */
  correct: z.int().nonnegative(),
  /** Why the right choice is right, shown with the result. */
  explanation: z.string().min(1),
});
export type QuizQuestion = z.infer<typeof QuizQuestionSchema>;

/**
 * True for a `quiz.json` written before every question was multiple choice with reasons for each choice. Such a
 * quiz is set aside: the chunk gets a new one.
 */
export function isLegacyQuiz(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || !("rounds" in raw) || !Array.isArray(raw.rounds)) return false;
  return raw.rounds.some(
    (round: unknown) =>
      typeof round === "object" &&
      round !== null &&
      "questions" in round &&
      Array.isArray(round.questions) &&
      round.questions.some(
        (question: unknown) =>
          typeof question !== "object" ||
          question === null ||
          !("kind" in question) ||
          question.kind !== "multiple-choice" ||
          !("code" in question) ||
          !("choices" in question) ||
          !Array.isArray(question.choices) ||
          question.choices.some((choice: unknown) => typeof choice === "string"),
      ),
  );
}

/** How well an answer did: worth 1 and 0 towards the score. */
export const VerdictSchema = z.enum(["correct", "incorrect"]);
export type Verdict = z.infer<typeof VerdictSchema>;

/** The user's answer to one question, graded. */
export const GradedAnswerSchema = z.strictObject({
  /** The letter of the choice the user picked, such as "B". */
  response: z.string().min(1),
  verdict: VerdictSchema,
  /** Why the answer got its verdict. */
  feedback: z.string().min(1),
});
export type GradedAnswer = z.infer<typeof GradedAnswerSchema>;

/** A graded round: one answer per question, in order, and the score against the pass threshold of the time. */
export const QuizResultSchema = z.strictObject({
  answers: z.array(GradedAnswerSchema).min(1),
  /** From 0 to 1: the mean of the answers' worth. */
  score: z.number().min(0).max(1),
  passThreshold: z.number().min(0).max(1),
  passed: z.boolean(),
});
export type QuizResult = z.infer<typeof QuizResultSchema>;

/** One set of questions. A round after a failed one starts with a fresh explanation of what was missed. */
export const QuizRoundSchema = z
  .strictObject({
    /** The missed concepts explained another way; null for the first round. */
    reexplanation: z.string().min(1).nullable(),
    questions: z.array(QuizQuestionSchema).min(1),
    /** Null until the user's answers are graded. */
    result: QuizResultSchema.nullable(),
  })
  .refine(
    (round) => round.result === null || round.result.answers.length === round.questions.length,
    "a graded round has one answer per question",
  );
export type QuizRound = z.infer<typeof QuizRoundSchema>;

/**
 * `chunks/NNN/quiz.json`: the quiz on one presentation of a chunk. Every round but the last is graded and failed:
 * a new round is only written after a failure.
 */
export const QuizSchema = z
  .strictObject({
    chunkId: ChunkIdSchema,
    /** The chunk as it was presented (its `appliedSha`). A chunk presented again gets a new quiz. */
    appliedSha: GitShaSchema,
    rounds: z.array(QuizRoundSchema).min(1),
  })
  .superRefine((quiz, ctx) => {
    quiz.rounds.slice(0, -1).forEach((round, i) => {
      if (round.result === null || round.result.passed) {
        ctx.addIssue({
          code: "custom",
          path: ["rounds", i, "result"],
          message: "only the last round may be ungraded or passed",
        });
      }
    });
  });
export type Quiz = z.infer<typeof QuizSchema>;
