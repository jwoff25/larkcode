import { type Chunk, type Config, type PlanChunk, type QuizQuestion, QuizQuestionSchema } from "@larkcode/schema";
import { z } from "zod";
import { type ExplainedFile, numberLines } from "./explain.js";
import type { RolePrompt } from "./roles.js";
import { writingGuide } from "./writing-guide.js";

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
  /** Every question asked in earlier rounds; none may be asked again. */
  previousPrompts: readonly string[];
  /** True after a failed round: the round must start by explaining the missed concepts again. */
  needsReexplanation: boolean;
}

/**
 * The round's schema: answers must be possible (a right choice that exists, distinct choices), no question may
 * repeat an earlier one, and a re-explanation comes exactly after a failed round.
 */
export function quizRoundSchema(context: QuizRoundContext): z.ZodType<QuizRoundDraft> {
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
      for (const problem of questionProblems(question)) {
        ctx.addIssue({ code: "custom", path: ["questions", i, problem.path], message: problem.message });
      }
    });
  });
}

function questionProblems(question: QuizQuestion): Array<{ path: string; message: string }> {
  const problems: Array<{ path: string; message: string }> = [];
  if (question.correct >= question.choices.length) {
    problems.push({ path: "correct", message: `there are ${question.choices.length} choices, numbered from 0` });
  }
  if (new Set(question.choices.map((c) => c.text.trim().toLowerCase())).size !== question.choices.length) {
    problems.push({ path: "choices", message: "every choice must be different" });
  }
  return problems;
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
      "Write multiple-choice questions about this chunk only, answerable from its code and explanation. Each " +
      "question has 3 or 4 choices (2 to 6 allowed), exactly one of them right, and correct is its 0-based index. " +
      "Make the wrong choices plausible: mistakes a learner who half-understood the chunk would really make, not " +
      "jokes or obvious fillers. Every choice has why: one or two sentences on why it is right or wrong, written to " +
      "a learner who picked it. explanation says why the right choice is right. Answers are checked against what " +
      "you write here, with no second look, so make sure the right choice really is right and the others are " +
      "really wrong.\n" +
      "Vary what the questions ask: what a snippet prints or returns, which line of an excerpt holds a bug you put " +
      "in, what a line does, what would break if the code changed. Put the snippet or excerpt in code, laid out as " +
      "it would be in the project's files (one statement per line, real indentation, no fence); the user sees it " +
      "with its lines numbered from 1, so name lines by those numbers. Otherwise code is null. The choices are " +
      'shown in a shuffled order, so never write "all of the above", "both A and B" or anything else that depends ' +
      "on their order.\n" +
      "Every question names the concept it checks. Use the annotations and why-notes, and when the user has edited " +
      'the chunk, ask about their edits too ("you changed X to Y; what does that affect?"). Never repeat a question ' +
      "from an earlier round.\n" +
      "After a failed round, reexplanation explains each missed concept again in a different way from the chunk's " +
      "explanation (another angle, an analogy, a worked example), and the new questions check those concepts again. " +
      "Otherwise reexplanation is null.\n\n" +
      writingGuide("quiz"),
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
