import type { ModelProvider } from "@larkcode/providers";
import { type CheckCommands, type CheckStatus, ProjectPathSchema } from "@larkcode/schema";
import { z } from "zod";
import { narrate } from "./activity.js";
import { missingChatFileIssues } from "./chat-files.js";
import {
  type CheckOutcome,
  type CheckStep,
  type CheckWorktree,
  describeFailure,
  failureSummary,
  isDependencyManifest,
  isEnvironmentFailure,
  runChecks,
} from "./checks.js";
import { CODE_CRAFT_RULES } from "./code-craft.js";
import { DependencyCrashWatch, findDependencyCrash } from "./dependency-crash.js";
import {
  type LatestVersionLookup,
  manifestRequirements,
  outdatedAddedDependencies,
  outdatedDependencyIssue,
  outdatedList,
} from "./dependency-versions.js";
import { designCodeRuleFor } from "./design-code.js";
import { ENV_FILES_RULE } from "./env-files.js";
import type { FileContent, GitHelper } from "./git.js";
import type { ProjectExplorer } from "./project-tools.js";
import { type RolePrompt, runRole } from "./roles.js";
import { isPrivatePath, renderFile } from "./snapshot.js";
import { writingGuide } from "./writing-guide.js";

/** How many times the planner may write the answer key before LarkCode gives up: the first try plus two fixes. */
export const MAX_ANSWER_KEY_ROUNDS = 3;

/** The checks the answer key must pass, in order. */
const ANSWER_KEY_STEPS: readonly CheckStep[] = ["setup", "build", "test"];

/**
 * A path a model may write: inside the project and outside LarkCode's state and git's folders. Env files are fine: the
 * model sees and writes their values hidden (see env-files.ts).
 */
export const WritablePathSchema = ProjectPathSchema.refine(
  (path) => !isPrivatePath(path),
  "must not be inside a .harness or .git folder",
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
    "will read and learn from, idiomatic for the project. Never write files inside a .git folder. " +
    `${ENV_FILES_RULE}\n\n` +
    `${CODE_CRAFT_RULES}\n\n` +
    writingGuide("code"),
  schema: AnswerKeyOutputSchema,
  render: ({ spec, project, checks, failure }) => {
    const parts = [
      `Approved spec:\n${spec}`,
      ...designCodeRuleFor(spec),
      project,
      `Check commands: ${JSON.stringify(checks ?? {})}`,
    ];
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
  | { type: "answer-key-failed"; round: number; problem: string }
  /** No answer key passed its checks, so LarkCode kept the last one; `message` says why, for the user. */
  | { type: "answer-key-unchecked"; message: string };

/** What `writeAnswerKey` needs. */
export interface WriteAnswerKeyContext {
  planner: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  baseSha: string;
  input: Omit<AnswerKeyPromptInput, "failure">;
  /** Lets the planner look at project files the request leaves out. */
  explorer?: ProjectExplorer;
  /** Looks up packages' current versions, so an answer key that adds one at an old major version is sent back once. */
  latestVersion?: LatestVersionLookup;
  onProgress: (event: AnswerKeyEvent) => void;
  signal?: AbortSignal;
}

/**
 * Has the planner write the answer key, commits it on top of `baseSha` (objects only, nothing in the working tree)
 * and runs setup, build and test on it. A failing check goes back to the planner, up to `MAX_ANSWER_KEY_ROUNDS`.
 * Checks never stop the plan being written: a failure that comes from the environment (a missing tool, uninstalled
 * dependencies) isn't retried, and after the last round the last answer key is kept with its failing check marked
 * `failed`, reported with an `answer-key-unchecked` event.
 * @throws LarkCodeError when the planner fails.
 */
export async function writeAnswerKey(context: WriteAnswerKeyContext): Promise<CheckedAnswerKey> {
  const { planner, git, worktree, baseSha, input, explorer, latestVersion, onProgress, signal } = context;
  let failure: AnswerKeyPromptInput["failure"];
  let last: { sha: string; files: FileContent[]; outcome: Extract<CheckOutcome, { ok: false }> } | undefined;
  let hasAskedForCurrentVersions = false;
  const crashWatch = new DependencyCrashWatch(latestVersion);
  /** Why LarkCode stopped asking for fixes early, when a package rather than the code was at fault. */
  let stopped: string | undefined;
  for (let round = 1; round <= MAX_ANSWER_KEY_ROUNDS; round++) {
    onProgress({ type: "answer-key-writing", round });
    const { value } = await runRole(planner, answerKeyPrompt, { ...input, failure }, { signal, explorer });
    const missingFiles = await missingChatFileIssues(git.cwd, value.files);
    if (missingFiles.length > 0 && round < MAX_ANSWER_KEY_ROUNDS) {
      failure = { files: value.files, problem: missingFiles.join("\n") };
      continue;
    }
    const sha = await git.commitFiles({ base: baseSha, files: value.files, message: "LarkCode: answer key" });
    // Before any check runs: code built on an old release can fail in ways no change to it fixes.
    if (!hasAskedForCurrentVersions && round < MAX_ANSWER_KEY_ROUNDS && latestVersion !== undefined) {
      hasAskedForCurrentVersions = true;
      const manifests = await Promise.all(
        value.files
          .filter((file) => isDependencyManifest(file.path))
          .map(async (file) => ({
            path: file.path,
            before: await git.tryShowFile(baseSha, file.path),
            after: file.content,
          })),
      );
      const outdated = await outdatedAddedDependencies(manifests, latestVersion);
      if (outdated.length > 0) {
        narrate(
          `The answer key adds older releases than the current ones: ${outdatedList(outdated)}. ` +
            "I'm asking the planner to start on the current versions instead.",
        );
        failure = { files: value.files, problem: outdatedDependencyIssue(outdated) };
        continue;
      }
    }
    let outcome = await runChecks(worktree, sha, ANSWER_KEY_STEPS);
    // A crash inside a package may be a flake (a download it makes, say): one more run tells.
    if (!outcome.ok && outcome.step !== "setup" && findDependencyCrash(outcome.result.output) !== undefined) {
      outcome = await worktree.runAgain(sha, ANSWER_KEY_STEPS);
    }
    if (outcome.ok)
      return { sha, files: value.files, checks: { build: status(outcome, "build"), test: status(outcome, "test") } };
    let problem = describeFailure(outcome);
    onProgress({ type: "answer-key-failed", round, problem });
    last = { sha, files: value.files, outcome };
    // Different code can't install a missing tool, so another round would only fail the same way.
    if (isEnvironmentFailure(outcome)) break;
    const crash = outcome.step === "setup" ? undefined : findDependencyCrash(outcome.result.output);
    if (crash !== undefined) {
      const manifest = value.files.find((file) => manifestRequirements(file.path, file.content)?.has(crash.name));
      const verdict = await crashWatch.judge(
        outcome,
        crash,
        manifest && manifestRequirements(manifest.path, manifest.content)?.get(crash.name),
      );
      narrate(verdict.note);
      if (verdict.stop !== undefined) {
        stopped = verdict.stop;
        break;
      }
      if (verdict.issue !== undefined) problem = `${verdict.issue}\n${problem}`;
    }
    failure = { files: value.files, problem };
  }
  if (last === undefined) throw new Error("writeAnswerKey: no round ran");
  const { outcome } = last;
  const summary = failureSummary(outcome);
  onProgress({
    type: "answer-key-unchecked",
    message:
      stopped !== undefined
        ? `${stopped} Planning goes on with the answer key as it is.`
        : isEnvironmentFailure(outcome)
          ? `LarkCode couldn't run the answer key's checks (${summary}). That looks like the environment rather than ` +
            `the code, so planning goes on without them. Check the "checks" commands in Settings.`
          : `The answer key still failed its checks (${summary}). Planning goes on with it anyway, so expect to fix ` +
            "that when the chunks get there.",
  });
  return {
    sha: last.sha,
    files: last.files,
    checks: { build: failedStatus(worktree, outcome, "build"), test: failedStatus(worktree, outcome, "test") },
  };
}

/** A check's status when `outcome.step` failed: earlier steps passed, later ones never ran. */
function failedStatus(
  worktree: Pick<CheckWorktree, "hasCommand">,
  outcome: Extract<CheckOutcome, { ok: false }>,
  step: CheckStep,
): CheckStatus {
  if (!worktree.hasCommand(step)) return "skipped";
  const order = ANSWER_KEY_STEPS.indexOf(step) - ANSWER_KEY_STEPS.indexOf(outcome.step);
  return order < 0 ? "passed" : order === 0 ? "failed" : "unchecked";
}

function status(outcome: Extract<CheckOutcome, { ok: true }>, step: CheckStep): CheckStatus {
  return outcome.passed.includes(step) ? "passed" : "skipped";
}
