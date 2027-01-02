import { parseArgs } from "node:util";
import {
  choiceLetter,
  LarkCodeError,
  nextStepHint,
  type QuizEvent,
  type QuizRoundState,
  reexplainChunk,
  skipQuiz,
  startQuiz,
  submitQuiz,
} from "@larkcode/core";
import { msg, t, textOf } from "@larkcode/i18n";
import { chunkName, type QuizQuestion, type QuizResult, type QuizRound } from "@larkcode/schema";
import { printNotes } from "./chunk-commands.js";
import { openStore, providersFor, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

const USAGE = msg(
  'quiz takes no arguments (start or show the quiz), "answer <answer>..." with one answer per question, or "skip"',
);

/**
 * `larkcode quiz` starts the quiz on the presented chunk (or shows the round waiting for answers) and, on a terminal,
 * asks each question and grades the answers. `quiz answer <answer>...` grades answers given on the command line;
 * `quiz skip` skips an optional quiz. In the current directory.
 */
export async function quizCommand(args: string[], io: Io): Promise<number> {
  const [action, ...rest] = args;
  const root = io.cwd;
  const store = await openStore(root, io);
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
        io.out(t`Answer with: larkcode quiz answer ${state.round.questions.map((_, i) => `<${i + 1}>`).join(" ")}`);
        return 0;
      }
      const responses: string[] = [];
      for (const [i, question] of state.round.questions.entries()) {
        responses.push(await io.ask(t`Answer ${i + 1} (A-${choiceLetter(question.choices.length - 1)}): `));
      }
      return gradeAndPrint(root, responses, io);
    }
    case "answer":
      if (rest.length === 0) throw new LarkCodeError(textOf(USAGE));
      return gradeAndPrint(root, rest, io);
    case "skip":
      if (rest.length > 0) throw new LarkCodeError(textOf(USAGE));
      await skipQuiz(root, { signal: io.signal });
      io.out(t`Skipped the quiz.`);
      io.out(t`Next: ${nextStepHint("AWAIT_DECISION")}`);
      return 0;
    default:
      throw new LarkCodeError(textOf(USAGE));
  }
}

async function gradeAndPrint(root: string, responses: readonly string[], io: Io): Promise<number> {
  const store = await openStore(root, io);
  const graded = await submitQuiz(root, responses, { signal: io.signal });
  printResult(graded.round, graded.result, io);
  io.out("");
  if (graded.result.passed) {
    io.out(t`You passed the quiz on "${chunkName(await store.readPlan(), graded.chunkId)}".`);
    io.out(t`Next: ${nextStepHint("AWAIT_DECISION")}`);
  } else {
    io.out(
      t`Not passed yet: ${percent(graded.result.score)}, and ${percent(graded.result.passThreshold)} passes. Run "larkcode quiz" for new questions, with what you missed explained another way.`,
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
  const store = await openStore(root, io);
  io.out(t`Explaining the chunk again, another way...`);
  const chunk = await reexplainChunk(root, {
    providerFor: await providersFor(store, io),
    focus: values.focus,
    signal: io.signal,
  });
  io.out("");
  io.out(chunk.summary);
  printNotes(chunk, io);
  io.out("");
  io.out(t`Next: ${nextStepHint((await store.readCursor()).phase)}`);
  return 0;
}

function printQuizProgress(event: QuizEvent, io: Io): void {
  io.out(event.round === 1 ? t`Writing the quiz...` : t`Writing new questions...`);
}

function printRound(state: QuizRoundState, name: string, io: Io): void {
  const { round, roundNumber } = state;
  io.out("");
  if (round.reexplanation) {
    io.out(t`What you missed, explained another way:`);
    io.out(round.reexplanation);
    io.out("");
  }
  io.out(t`Quiz on "${name}"${roundNumber > 1 ? t` (round ${roundNumber})` : ""}:`);
  round.questions.forEach((question, i) => {
    io.out("");
    io.out(`${i + 1}. ${question.prompt}`);
    for (const line of questionDetails(question)) io.out(`   ${line}`);
  });
}

/** What the user needs besides the prompt: the snippet, numbered, and the choices. */
function questionDetails(question: QuizQuestion): string[] {
  return [
    ...(question.code === null ? [] : numbered(question.code)),
    ...question.choices.map((choice, i) => `${choiceLetter(i)}) ${choice.text}`),
  ];
}

function printResult(round: QuizRound, result: QuizResult, io: Io): void {
  io.out("");
  io.out(t`Score: ${percent(result.score)}`);
  round.questions.forEach((question, i) => {
    const answer = result.answers[i];
    if (!answer) return;
    io.out("");
    io.out(`${i + 1}. ${textOf(VERDICT_LABELS[answer.verdict])}: ${question.prompt}`);
    const picked = question.choices[answer.response.charCodeAt(0) - 65];
    io.out(t`   Your answer: ${answer.response}${picked ? `) ${picked.text}` : ""}`);
    io.out(`   ${answer.feedback}`);
  });
}

const VERDICT_LABELS = { correct: msg("Right"), incorrect: msg("Not quite") } as const;

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

function numbered(code: string): string[] {
  const lines = code.replace(/\n$/, "").split("\n");
  const width = String(lines.length).length;
  return lines.map((line, i) => `${String(i + 1).padStart(width)} | ${line}`);
}
