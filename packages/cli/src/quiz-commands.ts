import { parseArgs } from "node:util";
import {
  choiceLetter,
  isCodeGraded,
  LarkCodeError,
  nextStepHint,
  type QuizEvent,
  type QuizRoundState,
  reexplainChunk,
  skipQuiz,
  startQuiz,
  submitQuiz,
} from "@larkcode/core";
import { assertNever, chunkName, type QuizQuestion, type QuizResult, type QuizRound } from "@larkcode/schema";
import { printNotes } from "./chunk-commands.js";
import { openStore, providersFor, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

const USAGE =
  'quiz takes no arguments (start or show the quiz), "answer <answer>..." with one answer per question, or "skip"';

/**
 * `larkcode quiz` starts the quiz on the presented chunk (or shows the round waiting for answers) and, on a terminal,
 * asks each question and grades the answers. `quiz answer <answer>...` grades answers given on the command line;
 * `quiz skip` skips an optional quiz. In the current directory.
 */
export async function quizCommand(args: string[], io: Io): Promise<number> {
  const [action, ...rest] = args;
  const root = io.cwd;
  const store = await openStore(root);
  switch (action) {
    case undefined: {
      const providerFor = await providersFor(store, io);
      const state = await startQuiz(root, {
        providerFor,
        onProgress: (event) => printQuizProgress(event, io),
        signal: io.signal,
      });
      printRound(state, chunkName(await store.readPlan(), state.chunkId), io);
      if (!io.ask) {
        io.out("");
        io.out(`Answer with: larkcode quiz answer ${state.round.questions.map((_, i) => `<${i + 1}>`).join(" ")}`);
        return 0;
      }
      const responses: string[] = [];
      for (const [i, question] of state.round.questions.entries()) {
        responses.push(await io.ask(`Answer ${i + 1}${answerHint(question)}: `));
      }
      return gradeAndPrint(root, responses, io);
    }
    case "answer":
      if (rest.length === 0) throw new LarkCodeError(USAGE);
      return gradeAndPrint(root, rest, io);
    case "skip":
      if (rest.length > 0) throw new LarkCodeError(USAGE);
      await skipQuiz(root, { signal: io.signal });
      io.out("Skipped the quiz.");
      io.out(`Next: ${nextStepHint("AWAIT_DECISION")}`);
      return 0;
    default:
      throw new LarkCodeError(USAGE);
  }
}

async function gradeAndPrint(root: string, responses: readonly string[], io: Io): Promise<number> {
  const store = await openStore(root);
  const providerFor = await providersFor(store, io);
  const graded = await submitQuiz(root, responses, {
    providerFor,
    onProgress: (event) => printQuizProgress(event, io),
    signal: io.signal,
  });
  printResult(graded.round, graded.result, io);
  io.out("");
  if (graded.result.passed) {
    io.out(`You passed the quiz on "${chunkName(await store.readPlan(), graded.chunkId)}".`);
    io.out(`Next: ${nextStepHint("AWAIT_DECISION")}`);
  } else {
    io.out(
      `Not passed yet: ${percent(graded.result.score)}, and ${percent(graded.result.passThreshold)} passes. ` +
        'Run "larkcode quiz" for new questions, with what you missed explained another way.',
    );
  }
  return 0;
}

/** `larkcode reexplain [path] [--focus <what's unclear>]`: explains the presented chunk again, differently. */
export async function reexplainCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { focus: { type: "string" } },
  });
  const root = singlePath("reexplain", positionals, io);
  const store = await openStore(root);
  io.out("Explaining the chunk again, another way...");
  const chunk = await reexplainChunk(root, {
    providerFor: await providersFor(store, io),
    focus: values.focus,
    signal: io.signal,
  });
  io.out("");
  io.out(chunk.summary);
  printNotes(chunk, io);
  io.out("");
  io.out(`Next: ${nextStepHint((await store.readCursor()).phase)}`);
  return 0;
}

function printQuizProgress(event: QuizEvent, io: Io): void {
  switch (event.type) {
    case "quiz-writing":
      io.out(event.round === 1 ? "Writing the quiz..." : "Writing new questions...");
      return;
    case "quiz-grading":
      io.out("Grading your answers...");
      return;
    default:
      assertNever(event);
  }
}

function printRound(state: QuizRoundState, name: string, io: Io): void {
  const { round, roundNumber } = state;
  io.out("");
  if (round.reexplanation) {
    io.out("What you missed, explained another way:");
    io.out(round.reexplanation);
    io.out("");
  }
  io.out(`Quiz on "${name}"${roundNumber > 1 ? ` (round ${roundNumber})` : ""}:`);
  round.questions.forEach((question, i) => {
    io.out("");
    io.out(`${i + 1}. ${question.prompt}`);
    for (const line of questionDetails(question)) io.out(`   ${line}`);
  });
}

/** What the user needs besides the prompt: the choices, the code, the lines to explain. */
function questionDetails(question: QuizQuestion): string[] {
  switch (question.kind) {
    case "multiple-choice":
      return question.choices.map((choice, i) => `${choiceLetter(i)}) ${choice}`);
    case "predict-output":
      return codeLines(question.code);
    case "spot-the-bug":
      return [`From ${question.file}:`, ...numbered(question.code)];
    case "explain-line": {
      const { startLine, endLine } = question.range;
      return [`${question.file}, ${startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`}`];
    }
    case "what-would-break":
      return [];
    default:
      return assertNever(question);
  }
}

function answerHint(question: QuizQuestion): string {
  switch (question.kind) {
    case "multiple-choice":
      return ` (A-${choiceLetter(question.choices.length - 1)})`;
    case "spot-the-bug":
      return " (line number)";
    case "predict-output":
    case "explain-line":
    case "what-would-break":
      return "";
    default:
      return assertNever(question);
  }
}

function printResult(round: QuizRound, result: QuizResult, io: Io): void {
  io.out("");
  io.out(`Score: ${percent(result.score)}`);
  round.questions.forEach((question, i) => {
    const answer = result.answers[i];
    if (!answer) return;
    io.out("");
    io.out(`${i + 1}. ${VERDICT_LABELS[answer.verdict]}: ${question.prompt}`);
    io.out(`   Your answer: ${answer.response}`);
    io.out(`   ${answer.feedback}`);
    if (!isCodeGraded(question)) io.out(`   A good answer: ${question.rubric.join("; ")}`);
  });
}

const VERDICT_LABELS = { correct: "Right", partial: "Partly right", incorrect: "Not quite" } as const;

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

function codeLines(code: string): string[] {
  return code.replace(/\n$/, "").split("\n");
}

function numbered(code: string): string[] {
  const lines = codeLines(code);
  const width = String(lines.length).length;
  return lines.map((line, i) => `${String(i + 1).padStart(width)} | ${line}`);
}
