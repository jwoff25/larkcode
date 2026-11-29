import { z } from "zod";
import { LineRangeSchema } from "./chunk.js";
import { ChunkIdSchema, GitShaSchema, ProjectPathSchema } from "./common.js";

/** The kinds of quiz question (PLAN.md section 6). */
export const QuizQuestionKindSchema = z.enum([
  "multiple-choice",
  "predict-output",
  "spot-the-bug",
  "explain-line",
  "what-would-break",
]);
export type QuizQuestionKind = z.infer<typeof QuizQuestionKindSchema>;

const questionBase = {
  /** The question as the user reads it. */
  prompt: z.string().min(1),
  /** What the question checks, in a few words. A missed concept is explained again before the next round. */
  concept: z.string().min(1),
};

/** Pick one of the choices. Graded by code. */
export const MultipleChoiceQuestionSchema = z.strictObject({
  ...questionBase,
  kind: z.literal("multiple-choice"),
  choices: z.array(z.string().min(1)).min(2).max(6),
  /** 0-based index of the right choice. */
  correct: z.int().nonnegative(),
  /** Why the right choice is right, shown with the result. */
  explanation: z.string().min(1),
});

/** Say what a snippet prints or returns. Graded by code: the answer must match, ignoring extra whitespace. */
export const PredictOutputQuestionSchema = z.strictObject({
  ...questionBase,
  kind: z.literal("predict-output"),
  /** The snippet to run in your head. */
  code: z.string().min(1),
  answer: z.string().min(1),
  /** Other ways of writing the same answer, such as `'a'` for `"a"`. */
  alsoAccept: z.array(z.string().min(1)),
  explanation: z.string().min(1),
});

/** Find the bug in a changed copy of the chunk's code. Graded by code: the user names the line. */
export const SpotTheBugQuestionSchema = z.strictObject({
  ...questionBase,
  kind: z.literal("spot-the-bug"),
  /** The chunk file the copy comes from. */
  file: ProjectPathSchema,
  /** An excerpt of the file with a bug put in. Lines are numbered from 1 within the excerpt. */
  code: z.string().min(1),
  /** The excerpt's lines that hold the bug; naming any of them is right. */
  bugLines: z.array(z.int().positive()).min(1),
  explanation: z.string().min(1),
});

/** Explain lines of the chunk in your own words. Graded by the model against the rubric. */
export const ExplainLineQuestionSchema = z.strictObject({
  ...questionBase,
  kind: z.literal("explain-line"),
  file: ProjectPathSchema,
  /** Lines of the file as it reads with the chunk applied. */
  range: LineRangeSchema,
  /** The points a good answer makes. Shown with the result. */
  rubric: z.array(z.string().min(1)).min(1),
});

/** "What would break if...": reason about a change to the code. Graded by the model against the rubric. */
export const WhatWouldBreakQuestionSchema = z.strictObject({
  ...questionBase,
  kind: z.literal("what-would-break"),
  rubric: z.array(z.string().min(1)).min(1),
});

/** One quiz question. */
export const QuizQuestionSchema = z.discriminatedUnion("kind", [
  MultipleChoiceQuestionSchema,
  PredictOutputQuestionSchema,
  SpotTheBugQuestionSchema,
  ExplainLineQuestionSchema,
  WhatWouldBreakQuestionSchema,
]);
export type QuizQuestion = z.infer<typeof QuizQuestionSchema>;

/** How well an answer did: worth 1, 0.5 and 0 towards the score. */
export const VerdictSchema = z.enum(["correct", "partial", "incorrect"]);
export type Verdict = z.infer<typeof VerdictSchema>;

/** The user's answer to one question, graded. */
export const GradedAnswerSchema = z.strictObject({
  /** What the user answered. A multiple-choice answer is stored as the choice's letter, such as "B". */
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
