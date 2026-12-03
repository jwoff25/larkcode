import {
  assertNever,
  type Chunk,
  type Config,
  type PlanChunk,
  type QuizQuestion,
  QuizQuestionSchema,
  VerdictSchema,
} from "@larkcode/schema";
import { z } from "zod";
import { countLines, type ExplainedFile, numberLines } from "./explain.js";
import type { RubricQuestion } from "./quiz-grading.js";
import type { RolePrompt } from "./roles.js";

/** The most questions in one round. */
export const MAX_QUIZ_QUESTIONS = 6;

const QuizRoundDraftShapeSchema = z.strictObject({
  reexplanation: z.string().min(1).nullable(),
  questions: z.array(QuizQuestionSchema).min(1).max(MAX_QUIZ_QUESTIONS),
});
/** A round as the quizmaster writes it. */
export type QuizRoundDraft = z.infer<typeof QuizRoundDraftShapeSchema>;

/** What a round's questions are checked against. */
export interface QuizRoundContext {
  /** The chunk's files as they read with the chunk applied. */
  files: readonly ExplainedFile[];
  /** Every question asked in earlier rounds; none may be asked again. */
  previousPrompts: readonly string[];
  /** True after a failed round: the round must start by explaining the missed concepts again. */
  needsReexplanation: boolean;
}

/**
 * The round's schema: answers must be possible (a right choice that exists, distinct choices, bug lines inside the
 * excerpt, lines that exist in a file the chunk changed), a spot-the-bug excerpt must differ from the real code, no
 * question may repeat an earlier one, and a re-explanation comes exactly after a failed round.
 */
export function quizRoundSchema(context: QuizRoundContext): z.ZodType<QuizRoundDraft> {
  const contents = new Map(
    context.files.flatMap((f) => (f.content === undefined ? [] : [[f.path, f.content] as const])),
  );
  const asked = new Set(context.previousPrompts.map(normalisePrompt));
  return QuizRoundDraftShapeSchema.superRefine((draft, ctx) => {
    if (context.needsReexplanation !== (draft.reexplanation !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["reexplanation"],
        message: context.needsReexplanation
          ? "the last round was failed: explain the missed concepts again, differently"
          : "this is the first round, so reexplanation must be null",
      });
    }
    const seen = new Set<string>();
    draft.questions.forEach((question, i) => {
      const prompt = normalisePrompt(question.prompt);
      if (asked.has(prompt) || seen.has(prompt)) {
        ctx.addIssue({
          code: "custom",
          path: ["questions", i, "prompt"],
          message: "this question was already asked; write a new one",
        });
      }
      seen.add(prompt);
      for (const problem of questionProblems(question, contents)) {
        ctx.addIssue({ code: "custom", path: ["questions", i, problem.path], message: problem.message });
      }
    });
  });
}

function questionProblems(
  question: QuizQuestion,
  contents: ReadonlyMap<string, string>,
): Array<{ path: string; message: string }> {
  const files = [...contents.keys()].join(", ");
  switch (question.kind) {
    case "multiple-choice": {
      const problems: Array<{ path: string; message: string }> = [];
      if (question.correct >= question.choices.length) {
        problems.push({ path: "correct", message: `there are ${question.choices.length} choices, numbered from 0` });
      }
      if (new Set(question.choices.map((c) => c.trim())).size !== question.choices.length) {
        problems.push({ path: "choices", message: "every choice must be different" });
      }
      return problems;
    }
    case "spot-the-bug": {
      const content = contents.get(question.file);
      if (content === undefined) return [{ path: "file", message: `use one of the chunk's files: ${files}` }];
      const lines = countLines(question.code);
      const problems: Array<{ path: string; message: string }> = [];
      if (question.bugLines.some((line) => line > lines)) {
        problems.push({ path: "bugLines", message: `the excerpt has lines 1 to ${lines}` });
      }
      if (content.includes(question.code.trim())) {
        problems.push({ path: "code", message: "the excerpt is the real code; put a bug in it" });
      }
      return problems;
    }
    case "explain-line": {
      const content = contents.get(question.file);
      if (content === undefined) return [{ path: "file", message: `use one of the chunk's files: ${files}` }];
      const lines = countLines(content);
      return question.range.endLine > lines
        ? [{ path: "range", message: `${question.file} has lines 1 to ${lines}; the range must be inside that` }]
        : [];
    }
    case "predict-output":
    case "what-would-break":
      return [];
    default:
      return assertNever(question);
  }
}

/** Questions compared without case or extra whitespace, so rewording only the spacing doesn't count as new. */
function normalisePrompt(prompt: string): string {
  return prompt.trim().toLowerCase().replace(/\s+/g, " ");
}

/** A question from a failed round that the user missed, for the re-explanation. */
export interface MissedQuestion {
  concept: string;
  prompt: string;
}

/** Input to the quizmaster's round prompt. */
export interface QuizRoundInput {
  depth: Config["depth"];
  planChunk: PlanChunk;
  chunk: Chunk;
  files: readonly ExplainedFile[];
  /** A diff from the chunk as presented to the user's files, when they have changed it. */
  edits: string | undefined;
  previousPrompts: readonly string[];
  /** Empty for the first round. */
  missed: readonly MissedQuestion[];
}

/** The quizmaster's prompt for one round of questions on a chunk. */
export function quizRoundPrompt(context: QuizRoundContext): RolePrompt<QuizRoundInput, QuizRoundDraft> {
  return {
    role: "quizmaster",
    name: "quiz_round",
    system:
      "You are the quizmaster in LarkCode, a coding harness that delivers code to a human in small chunks. Before " +
      "they move on, you check that they understood the chunk they were just shown.\n\n" +
      "Write questions about this chunk only, answerable from its code and explanation. Mix the kinds:\n" +
      "- multiple-choice: choices (2 to 6) and the 0-based index of the right one.\n" +
      "- predict-output: a short snippet using the chunk's code; answer is exactly what it prints or returns, with " +
      "alsoAccept listing other ways of writing the same value.\n" +
      "- spot-the-bug: an excerpt of one of the chunk's files with one bug put in; bugLines are the excerpt's line " +
      "numbers (from 1) that hold it. The excerpt must differ from the real code.\n" +
      "- explain-line: lines of a file (numbered as shown) to explain in their own words; rubric lists the points a " +
      "good answer makes.\n" +
      '- what-would-break: "what would break if..." about a change to the code; rubric lists the points.\n' +
      "Every question names the concept it checks. Use the annotations and why-notes, and when the user has edited " +
      'the chunk, ask about their edits too ("you changed X to Y; what does that affect?"). Never repeat a question ' +
      "from an earlier round.\n" +
      "After a failed round, reexplanation explains each missed concept again in a different way from the chunk's " +
      "explanation (another angle, an analogy, a worked example), and the new questions check those concepts again. " +
      "Otherwise reexplanation is null.",
    schema: quizRoundSchema(context),
    render: (input) => [{ role: "user", content: renderRoundInput(input) }],
  };
}

function renderRoundInput(input: QuizRoundInput): string {
  const { depth, planChunk, chunk, files, edits, previousPrompts, missed } = input;
  const count =
    depth === "teach"
      ? "Depth: teach. The reader is learning: write 3 to 5 questions."
      : "Depth: brief. The reader is experienced: write 2 or 3 sharp questions.";
  const parts = [
    count,
    `Chunk ${chunk.id}: ${planChunk.title}\nIntent: ${planChunk.intent}`,
    ...files.map((file) =>
      file.content === undefined
        ? `The chunk deletes ${file.path}.`
        : `${file.path} with the chunk applied:\n${numberLines(file.content)}`,
    ),
    `The explanation the user read:\n${chunk.summary}`,
    `Annotations:\n${chunk.annotations
      .map((a) => `- ${a.file} lines ${a.range.startLine}-${a.range.endLine} (${a.kind}): ${a.text}`)
      .join("\n")}`,
    chunk.whyNotes.length === 0
      ? "No why-notes."
      : `Why-notes:\n${chunk.whyNotes.map((n) => `- ${n.decision}, not ${n.alternative}: ${n.reason}`).join("\n")}`,
    edits === undefined ? "The user hasn't edited the chunk." : `The user's edits to the chunk:\n${edits}`,
  ];
  if (previousPrompts.length > 0) {
    parts.push(`Questions already asked (don't repeat them):\n${previousPrompts.map((p) => `- ${p}`).join("\n")}`);
  }
  if (missed.length > 0) {
    parts.push(
      `The user failed the last round. They missed:\n${missed.map((m) => `- ${m.concept}: ${m.prompt}`).join("\n")}`,
    );
  }
  return parts.join("\n\n");
}

const GradingShapeSchema = z.strictObject({
  grades: z.array(
    z.strictObject({
      /** The question's number, as given. */
      question: z.int().positive(),
      verdict: VerdictSchema,
      /** One or two sentences to the user on what their answer got right and what it missed. */
      feedback: z.string().min(1),
    }),
  ),
});
/** The quizmaster's grades for the answers graded against a rubric. */
export type Grading = z.infer<typeof GradingShapeSchema>;

/** The grading schema: exactly one grade per question number in `numbers`. */
export function gradingSchema(numbers: readonly number[]): z.ZodType<Grading> {
  return GradingShapeSchema.superRefine((grading, ctx) => {
    const given = grading.grades.map((g) => g.question);
    const missing = numbers.filter((n) => !given.includes(n));
    const extra = given.filter((n, i) => !numbers.includes(n) || given.indexOf(n) !== i);
    if (missing.length > 0 || extra.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["grades"],
        message: `grade each of questions ${numbers.join(", ")} exactly once`,
      });
    }
  });
}

/** One answer to grade against its question's rubric. */
export interface RubricAnswer {
  /** 1-based question number in the round. */
  number: number;
  question: RubricQuestion;
  /** For explain-line: the lines being explained. */
  excerpt: string | undefined;
  response: string;
}

/** The quizmaster's prompt for grading free-text answers against their rubrics. */
export function quizGradingPrompt(numbers: readonly number[]): RolePrompt<readonly RubricAnswer[], Grading> {
  return {
    role: "quizmaster",
    name: "quiz_grading",
    system:
      "You are the quizmaster in LarkCode, grading a learner's answers about code they were just shown. Grade each " +
      "answer against its rubric: correct when it makes the rubric's points (in any words), partial when it makes " +
      "some of them or is right but vague, incorrect when it is wrong or misses the point. Judge understanding, not " +
      "spelling or style. The feedback speaks to the learner: what they got right and what they missed.",
    schema: gradingSchema(numbers),
    render: (answers) => [
      {
        role: "user",
        content: answers
          .map(({ number, question, excerpt, response }) =>
            [
              `Question ${number}: ${question.prompt}`,
              ...(excerpt === undefined ? [] : [`The lines:\n${excerpt}`]),
              `Rubric:\n${question.rubric.map((point) => `- ${point}`).join("\n")}`,
              `Answer:\n${response}`,
            ].join("\n"),
          )
          .join("\n\n"),
      },
    ],
  };
}
