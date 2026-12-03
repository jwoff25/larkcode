import type { ModelProvider } from "@larkcode/providers";
import { type CheckCommands, type CheckStatus, ProjectPathSchema } from "@larkcode/schema";
import { z } from "zod";
import { type CheckOutcome, type CheckStep, type CheckWorktree, describeFailure } from "./checks.js";
import { LarkCodeError } from "./errors.js";
import type { FileContent, GitHelper } from "./git.js";
import { type RolePrompt, runRole } from "./roles.js";
import { isPrivatePath, renderFile } from "./snapshot.js";

/** How many times the planner may write the answer key before LarkCode gives up: the first try plus two fixes. */
export const MAX_ANSWER_KEY_ROUNDS = 3;

/** The checks the answer key must pass, in order. */
const ANSWER_KEY_STEPS: readonly CheckStep[] = ["setup", "build", "test"];

/** A path a model may write: inside the project and outside LarkCode's state, git's folder and `.env` files. */
export const WritablePathSchema = ProjectPathSchema.refine(
  (path) => !isPrivatePath(path),
  "must not be inside .harness/ or a .git folder, or a .env file",
);

/** One whole file, as a model writes it. */
export const FileContentSchema = z.strictObject({ path: WritablePathSchema, content: z.string() });

/** A zod refinement that reports any path listed twice in an array of `{ path }`. */
export function refineUniquePaths(files: readonly { path: string }[], ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  files.forEach((file, i) => {
    if (seen.has(file.path))
      ctx.addIssue({ code: "custom", path: [i, "path"], message: `${file.path} is listed twice` });
    seen.add(file.path);
  });
}

/** The planner's reference implementation: every file it adds or changes, in full. */
export const AnswerKeyOutputSchema = z.strictObject({
  files: z.array(FileContentSchema).min(1).superRefine(refineUniquePaths),
});
export type AnswerKeyOutput = z.infer<typeof AnswerKeyOutputSchema>;

/** Input to the answer-key prompt. */
export interface AnswerKeyPromptInput {
  spec: string;
  /** The project as prompt text (see `renderSnapshot`). */
  project: string;
  checks: CheckCommands | undefined;
  /** Set on a retry: the previous attempt and how its checks failed. */
  failure?: { files: readonly FileContent[]; problem: string };
}

/** Asks the planner for the complete reference implementation of the approved spec. */
export const answerKeyPrompt: RolePrompt<AnswerKeyPromptInput, AnswerKeyOutput> = {
  role: "planner",
  name: "answer_key",
  system:
    "You are the planner in LarkCode, a coding harness that designs a whole solution first, then delivers it to a " +
    "human in small, reviewed chunks with explanations.\n\n" +
    "Write the complete reference implementation (the answer key) of the approved spec: every file you add or " +
    "change, each in full. Files you don't list stay as they are. Include the tests the spec calls for. The answer " +
    "key is checked by running the project's setup, build and test commands in a fresh copy of the project, and it " +
    "must pass them. It is hidden from the user and is later delivered in small chunks, so write code a person " +
    "will read and learn from: idiomatic for the project, small focused functions, clear names, and comments that " +
    "explain why rather than what. Never write files inside .harness/ or a .git folder, or .env files.",
  schema: AnswerKeyOutputSchema,
  render: ({ spec, project, checks, failure }) => {
    const parts = [`Approved spec:\n${spec}`, project, `Check commands: ${JSON.stringify(checks ?? {})}`];
    const messages = [{ role: "user" as const, content: parts.join("\n\n") }];
    if (!failure) return messages;
    return [
      ...messages,
      { role: "assistant" as const, content: failure.files.map((f) => renderFile(f.path, f.content)).join("\n\n") },
      {
        role: "user" as const,
        content: `Those files failed a check.\n${failure.problem}\n\nFix the problem and return the complete set of files again.`,
      },
    ];
  },
};

/** A written and checked answer key. */
export interface CheckedAnswerKey {
  sha: string;
  files: FileContent[];
  checks: { build: CheckStatus; test: CheckStatus };
}

/** Progress reported while the answer key is written and checked. */
export type AnswerKeyEvent =
  | { type: "answer-key-writing"; round: number }
  | { type: "answer-key-failed"; round: number; problem: string };

/** What `writeAnswerKey` needs. */
export interface WriteAnswerKeyContext {
  planner: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  baseSha: string;
  input: Omit<AnswerKeyPromptInput, "failure">;
  onProgress: (event: AnswerKeyEvent) => void;
  signal?: AbortSignal;
}

/**
 * Has the planner write the answer key, commits it on top of `baseSha` (objects only, nothing in the working tree)
 * and runs setup, build and test on it. A failing check goes back to the planner, up to `MAX_ANSWER_KEY_ROUNDS`.
 * @throws LarkCodeError when the planner fails or the answer key still fails its checks after the last round.
 */
export async function writeAnswerKey(context: WriteAnswerKeyContext): Promise<CheckedAnswerKey> {
  const { planner, git, worktree, baseSha, input, onProgress, signal } = context;
  let failure: AnswerKeyPromptInput["failure"];
  for (let round = 1; round <= MAX_ANSWER_KEY_ROUNDS; round++) {
    onProgress({ type: "answer-key-writing", round });
    const { value } = await runRole(planner, answerKeyPrompt, { ...input, failure }, { signal });
    const sha = await git.commitFiles({ base: baseSha, files: value.files, message: "LarkCode: answer key" });
    const outcome = await worktree.run(sha, ANSWER_KEY_STEPS);
    if (outcome.ok)
      return { sha, files: value.files, checks: { build: status(outcome, "build"), test: status(outcome, "test") } };
    const problem = describeFailure(outcome);
    onProgress({ type: "answer-key-failed", round, problem });
    failure = { files: value.files, problem };
  }
  throw new LarkCodeError(
    `The answer key still failed its checks after ${MAX_ANSWER_KEY_ROUNDS} attempts, so no plan was written. ` +
      `${failure?.problem ?? ""}\nIf the check commands are wrong, fix "checks" in .harness/config.json and run ` +
      `"larkcode plan" again.`,
  );
}

function status(outcome: Extract<CheckOutcome, { ok: true }>, step: CheckStep): CheckStatus {
  return outcome.passed.includes(step) ? "passed" : "skipped";
}
