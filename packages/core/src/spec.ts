import { resolve } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { type CheckCommands, CheckCommandsSchema, type Role } from "@larkcode/schema";
import { z } from "zod";
import { GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { assertNotReadOnly } from "./read-only.js";
import { type RolePrompt, runRole } from "./roles.js";
import { readProjectSnapshot, renderSnapshot, workingTreeReader } from "./snapshot.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";

/** At most this many clarifying questions are asked before the spec is written. */
export const MAX_SPEC_QUESTIONS = 5;

/** At most this many suggested answers come with a clarifying question. */
export const MAX_SUGGESTED_ANSWERS = 4;

/** A clarifying question with the answers the planner suggests, most likely first (empty for an open question). */
export const SpecQuestionSchema = z.strictObject({
  question: z.string().min(1),
  suggestions: z.array(z.string().trim().min(1).max(200)).max(MAX_SUGGESTED_ANSWERS),
});
export type SpecQuestion = z.infer<typeof SpecQuestionSchema>;

/** The planner's clarifying questions about a request. An empty list means the request is clear enough. */
export const SpecQuestionsSchema = z.strictObject({
  questions: z.array(SpecQuestionSchema).max(MAX_SPEC_QUESTIONS),
});
export type SpecQuestions = z.infer<typeof SpecQuestionsSchema>;

/** The planner's spec, which core renders into `spec.md`. */
export const SpecDraftSchema = z.strictObject({
  title: z.string().min(1).max(100),
  goal: z.string().min(1),
  /** Markdown: components, data shapes, interfaces, error handling, testing approach. */
  design: z.string().min(1),
  assumptions: z.array(z.string().min(1)),
  outOfScope: z.array(z.string().min(1)),
  decisions: z.array(z.strictObject({ decision: z.string().min(1), reason: z.string().min(1) })),
  checks: CheckCommandsSchema,
});
export type SpecDraft = z.infer<typeof SpecDraftSchema>;

/** A clarifying question and the user's answer. */
export interface QuestionAndAnswer {
  question: string;
  answer: string;
}

/** Input to the spec prompts. */
export interface SpecPromptInput {
  request: string;
  /** The project as prompt text (see `renderSnapshot`). */
  project: string;
  /** Empty when the planner had no questions or nobody was there to answer them. */
  answers: readonly QuestionAndAnswer[];
  /**
   * Set when revising: the current `spec.md` and check commands (either possibly edited by the user) and what the
   * user wants changed.
   */
  revision?: { spec: string; checks: CheckCommands | undefined; feedback: string };
  /** True for a quick change from the chat: a short spec, approved without review. */
  quick?: boolean;
}

const PLANNER_INTRO =
  "You are the planner in LarkCode, a coding harness that does the opposite of vibe coding: it designs the whole " +
  "solution first, then delivers it to a human in small, reviewed chunks of about 50 lines, with explanations.";

/** Asks the planner what it needs to know before writing a spec. */
export const specQuestionsPrompt: RolePrompt<Omit<SpecPromptInput, "answers" | "revision">, SpecQuestions> = {
  role: "planner",
  name: "spec_questions",
  system:
    `${PLANNER_INTRO}\n\nBefore writing a spec, list the clarifying questions whose answers would change the design ` +
    `(at most ${MAX_SPEC_QUESTIONS}). Ask about scope, interfaces, inputs and outputs, and constraints, not about ` +
    "details you can sensibly decide yourself. Each question should be answerable in a sentence. Ask one thing per " +
    `question. For each, suggest 2 to ${MAX_SUGGESTED_ANSWERS} short answers the user can pick from (a few words ` +
    "each, distinct from each other, the one you would choose first); the user can always type their own instead. " +
    "Leave suggestions empty only when no sensible answer can be guessed, such as a name only the user knows. If " +
    "the request is already clear, return an empty list.",
  schema: SpecQuestionsSchema,
  render: ({ request, project }) => [{ role: "user", content: `Request: ${request}\n\n${project}` }],
};

/** Asks the planner for the spec, or for a revised spec when `revision` is set. */
export const specDraftPrompt: RolePrompt<SpecPromptInput, SpecDraft> = {
  role: "planner",
  name: "spec",
  system:
    `${PLANNER_INTRO}\n\nWrite the design spec for the request. The human approves it before any code is written, ` +
    "and every later step (the reference implementation, the chunk plan and each chunk) follows it, so be concrete: " +
    "name the files, modules, functions and data shapes, say how errors are handled, and say how it is tested. Fit " +
    "the existing project's language, layout and style. Keep the scope to what was asked; list sensible extras " +
    "under outOfScope rather than building them. Record each assumption you made and each real design choice " +
    "(with the reason) in decisions.\n\n" +
    "checks are the project's own commands, each a program and its arguments with no shell (for example " +
    '["npm", "test"]): setup installs dependencies in a fresh copy of the project, build compiles or type-checks ' +
    "it, test runs the tests. Use the commands the project already has where they exist. Leave one out only when " +
    "the project has no such step.",
  schema: SpecDraftSchema,
  render: ({ request, project, answers, revision, quick }) => {
    const parts = [`Request: ${request}`, project];
    if (quick) {
      parts.push(
        "This is a quick change the user asked for in chat, delivered in one to a few small chunks without a " +
          "spec review. Keep the spec short (a few lines per section) and the change as small as the request allows.",
      );
    }
    if (answers.length > 0) {
      parts.push(`Clarifying questions and the user's answers:\n${answers.map(formatAnswer).join("\n")}`);
    }
    if (revision) {
      parts.push(
        `The current spec (the user may have edited it; keep their edits unless the feedback says otherwise):\n` +
          `${revision.spec}\n\nThe current check commands (the user may have edited them too; keep them unless the ` +
          `feedback says otherwise): ${JSON.stringify(revision.checks ?? {})}\n\n` +
          `Revise it to address this feedback: ${revision.feedback}`,
      );
    }
    return [{ role: "user", content: parts.join("\n\n") }];
  },
};

/** What to write the spec from: a new request, or feedback on the current spec. */
export type SpecSource = { kind: "request"; request: string } | { kind: "feedback"; feedback: string };

/** Options for `writeSpec`. */
export interface WriteSpecOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /**
   * Asks the user one clarifying question, with the planner's suggested answers to offer as numbered choices, and
   * returns the answer: a suggestion's text, the user's own words, or "" to let the planner decide (a bare choice
   * number such as "2" is read as that suggestion). Leave unset when nobody can answer (not a terminal); the planner
   * then records its assumptions in the spec instead.
   */
  ask?: (question: string, suggestions: readonly string[]) => Promise<string>;
  /** Called once the phase allows the step, before any model call, so a client can say what is happening. */
  onStart?: () => void;
  /** True for a quick change from the chat: no clarifying questions, and a short spec (see `startQuickChange`). */
  quick?: boolean;
}

/** What `writeSpec` wrote. */
export interface WriteSpecResult {
  draft: SpecDraft;
  /** The questions the user answered; empty when there were none or nobody could answer. */
  answers: QuestionAndAnswer[];
  specPath: string;
}

/**
 * Runs the SPEC phase: asks the planner's clarifying questions (new requests only), writes `spec.md`,
 * `request.md` and the proposed `checks` in `config.json`, then moves to SPEC_REVIEW. A new request is allowed at
 * SPEC or SPEC_REVIEW (starting the spec over); feedback only at SPEC_REVIEW.
 * @throws LarkCodeError at the wrong phase, or when the planner model fails.
 */
export async function writeSpec(
  projectRoot: string,
  source: SpecSource,
  options: WriteSpecOptions,
): Promise<WriteSpecResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "write the spec");
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  if (source.kind === "request") requirePhase(cursor, ["SPEC", "SPEC_REVIEW"], "write a spec");
  else requirePhase(cursor, ["SPEC_REVIEW"], "revise the spec");
  options.onStart?.();

  const git = new GitHelper(root, { signal: options.signal });
  const [config, snapshot] = await Promise.all([
    store.readConfig(),
    git.listFiles().then((paths) => readProjectSnapshot(paths, workingTreeReader(root))),
  ]);
  const planner = options.providerFor("planner");
  const roleOptions = { signal: options.signal };
  const project = renderSnapshot(snapshot);

  let request: string;
  let answers: QuestionAndAnswer[] = [];
  let revision: SpecPromptInput["revision"];
  if (source.kind === "request") {
    request = source.request;
    answers = options.quick ? [] : await askQuestions(planner, { request, project }, options);
  } else {
    const [savedRequest, spec] = await Promise.all([
      store.readText(HARNESS_FILES.request),
      store.readText(HARNESS_FILES.spec),
    ]);
    request = savedRequest.trim();
    const { timeoutMs: _timeoutMs, ...checks } = config.checks ?? {};
    revision = { spec, checks, feedback: source.feedback };
  }

  const { value: draft } = await runRole(
    planner,
    specDraftPrompt,
    { request, project, answers, revision, quick: options.quick },
    roleOptions,
  );
  await Promise.all([
    store.writeText(HARNESS_FILES.request, `${request}\n`),
    store.writeText(HARNESS_FILES.spec, renderSpec(draft, request)),
    // Keep a timeout the user set; the commands come from the new spec.
    store.writeConfig({ ...config, checks: { ...draft.checks, timeoutMs: config.checks?.timeoutMs } }),
  ]);
  if (cursor.phase === "SPEC") await moveTo(store, cursor, "SPEC_REVIEW", { now });
  return { draft, answers, specPath: store.path(HARNESS_FILES.spec) };
}

async function askQuestions(
  planner: ModelProvider,
  input: { request: string; project: string },
  options: WriteSpecOptions,
): Promise<QuestionAndAnswer[]> {
  const { ask } = options;
  if (!ask) return [];
  const { value } = await runRole(planner, specQuestionsPrompt, input, { signal: options.signal });
  const answers: QuestionAndAnswer[] = [];
  // One at a time: each question waits for the user.
  for (const { question, suggestions } of value.questions) {
    const answer = resolveSuggestedAnswer(await ask(question, suggestions), suggestions);
    answers.push({ question, answer: answer || "(no answer: use your judgement and record it as an assumption)" });
  }
  return answers;
}

/**
 * The answer the user meant: a bare choice number ("2", "2.", "(2)") picks that suggestion; anything else is the
 * user's own answer, trimmed. "" means no answer.
 */
export function resolveSuggestedAnswer(answer: string, suggestions: readonly string[]): string {
  const trimmed = answer.trim();
  const choice = /^\(?(\d{1,2})[.)]?$/.exec(trimmed);
  if (!choice) return trimmed;
  return suggestions[Number(choice[1]) - 1] ?? trimmed;
}

/** Renders a spec draft as the Markdown in `spec.md`. */
export function renderSpec(draft: SpecDraft, request: string): string {
  const quoted = request
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return [
    `# ${draft.title}`,
    `> **Request**\n>\n${quoted}`,
    `## Goal\n\n${draft.goal.trim()}`,
    `## Design\n\n${draft.design.trim()}`,
    `## Assumptions\n\n${bullets(draft.assumptions)}`,
    `## Out of scope\n\n${bullets(draft.outOfScope)}`,
    `## Checks\n\nThese run in a temporary copy of the project to check the answer key and that every chunk builds. ` +
      `Change them under \`checks\` in \`.harness/config.json\`.\n\n${renderChecks(draft.checks)}`,
    `## Decisions log\n\n${bullets(draft.decisions.map((d) => `**${d.decision}**: ${d.reason}`))}`,
  ]
    .join("\n\n")
    .concat("\n");
}

function renderChecks(checks: CheckCommands): string {
  return (["setup", "build", "test"] as const)
    .map((step) => {
      const command = checks[step];
      return `- ${step}: ${command ? `\`${command.join(" ")}\`` : "not set"}`;
    })
    .join("\n");
}

function bullets(items: readonly string[]): string {
  return items.length === 0 ? "_None._" : items.map((item) => `- ${item}`).join("\n");
}

function formatAnswer({ question, answer }: QuestionAndAnswer): string {
  return `Q: ${question}\nA: ${answer}`;
}
