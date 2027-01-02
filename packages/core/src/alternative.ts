import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import { type Attempt, type Budget, isTestFile, type PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { narrate } from "./activity.js";
import { NotTheCodeError } from "./bug-hunt.js";
import { missingChatFileIssues } from "./chat-files.js";
import {
  type CheckOutcome,
  type CheckStep,
  type CheckWorktree,
  describeFailure,
  failureSummary,
  isDependencyManifest,
  newTestFailure,
  rememberingRuns,
  smokeProblem,
  smokeSteps,
} from "./checks.js";
import {
  type ChunkCodeEvent,
  type ChunkFileState,
  EXISTING_TESTS_RULE,
  MAX_CHUNK_CODE_ROUNDS,
  REPLY_FILE_RULES,
  reportPreExisting,
  truncateDiff,
} from "./chunk-code.js";
import { chunkFixPrompt, chunkToFix, isFixing } from "./chunk-fix.js";
import { type FileChangeRules, type FilesPrompt, LOOP_FILE_RULES } from "./chunk-loop.js";
import {
  CHUNK_TITLE_RULE,
  checkBudget,
  chunkLineLimit,
  lineBudgetLine,
  oversizeWarning,
  withOverBudget,
} from "./chunk-plan.js";
import { CODE_CRAFT_RULES } from "./code-craft.js";
import { DependencyCrashWatch, findDependencyCrash } from "./dependency-crash.js";
import {
  type LatestVersionLookup,
  manifestRequirements,
  outdatedAddedDependencies,
  outdatedDependencyIssue,
  outdatedList,
} from "./dependency-versions.js";
import { renderDesignCode } from "./design-code.js";
import { LarkCodeError } from "./errors.js";
import { refineUniquePaths } from "./file-content.js";
import { FileChangeSchema, type FilesReply, type WithWholeFiles } from "./file-edits.js";
import { FilesWriter } from "./files-writer.js";
import { diagnoseFailure, diagnosisIssue, diagnosisNote, fixRoundGaveUp } from "./fix-diagnosis.js";
import type { FixReviewer } from "./fix-review.js";
import { isGeneratedPath, isLockfile } from "./generated-files.js";
import type { FileContent, GitHelper } from "./git.js";
import type { ProjectExplorer } from "./project-tools.js";
import { REVIEW_LIMITS, ReviewLimit, type ReviewLimits } from "./review-limit.js";
import { renderCurrentFile } from "./snapshot.js";
import { writingGuide } from "./writing-guide.js";

/** The chunker's alternative to a rejected chunk: a different approach, and the files that implement it. */
export const AlternativeReplySchema = z.strictObject({
  /** One sentence on how this approach differs from the rejected ones. */
  approach: z.string().min(1),
  title: z.string().min(1).max(100),
  intent: z.string().min(1),
  files: z.array(FileChangeSchema).min(1).superRefine(refineUniquePaths),
});
export type AlternativeReply = z.infer<typeof AlternativeReplySchema> & Pick<FilesReply, "notTheCode">;

/** An `AlternativeReply` with its edits applied: the full new contents of each file. */
export type AlternativeOutput = WithWholeFiles<AlternativeReply>;

/** A rejected approach as the chunker sees it: the attempt, and its code when LarkCode still has it. */
export interface RejectedApproach {
  attempt: Attempt;
  /** The rejected chunk's diff, or undefined when it is no longer known. */
  patch: string | undefined;
}

/** Input to the alternative prompt. */
export interface AlternativePromptInput {
  spec: string;
  /** The HLD's mocks (see `splitDesignCode`); unset or "" without any. */
  designCode?: string;
  conventions: string;
  chunk: PlanChunk;
  rejected: readonly RejectedApproach[];
  /** The chunk's planned files: as they are now, and as the plan (the rejected approach) would leave them. */
  files: readonly ChunkFileState[];
  /** The chunks still to come, which may rely on what this chunk provides. */
  laterChunks: readonly PlanChunk[];
  budget: Budget;
  /** Set on a retry: the previous attempt and what was wrong with it. */
  problems?: { previous: AlternativeOutput; issues: readonly string[] };
}

/** The chunker's instructions for an alternative or a fix. */
const alternativeSystem = (rules: FileChangeRules) =>
  "You are the chunker in LarkCode, a coding harness that delivers a planned implementation to a human in small " +
  "chunks, each reviewed before the next.\n\n" +
  "The user sent this chunk back. Usually they rejected the way it was written: write it again with a genuinely " +
  "different approach that answers their reason. When the newest attempt is marked as a fix, they found a problem " +
  "in it instead (an error, something that doesn't work when they try it): keep its approach and code, and fix " +
  "the problem. A fix may change any file of the project the problem lies in, an earlier chunk's file too; read it " +
  "first. Rules:\n" +
  "- Never repeat a rejected approach, and never return a fixed chunk unchanged.\n" +
  "- Do what the chunk is for, so the project keeps moving towards the spec. You may change the chunk's title, " +
  "intent and files to fit the new approach, but keep what later chunks rely on working where you can.\n" +
  `- ${rules.change}\n` +
  "- Aim for the line budget, and leave the project building.\n" +
  `- ${EXISTING_TESTS_RULE}\n` +
  "- Follow the conventions the user's edits taught.\n" +
  "- Keep the project runnable: if the chunk adds to the program's entry point (the server, CLI or app file the " +
  "user runs), the new approach still wires its work in, so the user can run it after this chunk.\n" +
  CHUNK_TITLE_RULE +
  "\n\n" +
  `${CODE_CRAFT_RULES}\n\n` +
  writingGuide("code");

/** The chunker's prompt for a different approach to a chunk the user rejected. */
export const alternativePrompt: FilesPrompt<AlternativePromptInput, AlternativeReply> = {
  role: "chunker",
  name: "chunk_alternative",
  system: alternativeSystem(REPLY_FILE_RULES),
  schema: AlternativeReplySchema,
  render: (input) => renderAlternativeMessages(input),
  loop: {
    system: alternativeSystem(LOOP_FILE_RULES),
    finish: AlternativeReplySchema.omit({ files: true }),
    pathProblem: (path) => (isGeneratedPath(path) ? `${path} is generated, so a chunk can't change it` : undefined),
  },
};

function renderAlternativeMessages(input: AlternativePromptInput): { role: "user" | "assistant"; content: string }[] {
  const { spec, designCode, conventions, chunk, rejected, files, laterChunks, budget, problems } = input;
  const limit = chunkLineLimit(chunk, budget);
  const parts = [
    `Approved spec:\n${spec}`,
    ...renderDesignCode(designCode),
    `Conventions:\n${conventions}`,
    `This chunk (${chunk.id}): ${chunk.title}\nIntent: ${chunk.intent}\nFiles: ${chunk.files.join(", ")}\n` +
      lineBudgetLine(limit),
    ...rejected.map(({ attempt, patch }, i) => renderAttempt(attempt, patch, i + 1)),
    ...files.map((file) =>
      file.current === undefined ? `${file.path} doesn't exist yet.` : renderCurrentFile(file.path, file.current),
    ),
    laterChunks.length === 0
      ? "This is the last chunk."
      : `Chunks still to come:\n${laterChunks.map((c) => `- ${c.id} ${c.title} (${c.files.join(", ")}; depends on ${c.dependsOn.join(", ") || "nothing"}): ${c.intent}`).join("\n")}`,
  ];
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: parts.join("\n\n") }];
  if (!problems) return messages;
  return [
    ...messages,
    { role: "assistant", content: JSON.stringify(problems.previous) },
    {
      role: "user",
      content: `That alternative didn't pass LarkCode's checks:\n${problems.issues.map((i) => `- ${i}`).join("\n")}\n\nReturn a corrected one. A file you leave out stays as it was in your previous answer, so copy any edit's \`find\` text from the file as that answer left it.`,
    },
  ];
}

/** One earlier attempt at the chunk, for the prompt: a rejected approach, or a version sent back to be fixed. */
function renderAttempt(attempt: Attempt, patch: string | undefined, n: number): string {
  const code = patch === undefined ? "" : `\nIts code:\n${truncateDiff(patch)}`;
  if (attempt.kind === "fix") {
    return `Attempt ${n}, marked as a fix: ${attempt.summary}\nWhat the user found wrong: ${attempt.reason}\nKeep this approach and fix it.${code}`;
  }
  return `Rejected approach ${n}: ${attempt.summary}\nThe user's reason: ${attempt.reason ?? "(none given)"}${code}`;
}

/** A checked alternative: its commit on the base snapshot and how the plan entry should now read. */
export interface CheckedAlternative {
  appliedSha: string;
  /** The plan entry rewritten for the new approach: title, intent, files and line count. */
  planChunk: PlanChunk;
  /** Whether it is the best of several that all fail their checks. */
  isFailing?: boolean;
}

/** What `writeAlternative` needs. */
export interface WriteAlternativeContext {
  chunker: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  /** The snapshot the alternative applies to. */
  baseSha: string;
  input: Omit<AlternativePromptInput, "problems">;
  /** Lets the chunker look at project files the request leaves out. */
  explorer?: ProjectExplorer;
  /** Looks up packages' current versions, so an alternative that adds one at an old major version is sent back once. */
  latestVersion?: LatestVersionLookup;
  /** Whether a model that can may write it in a loop (see `FilesWriter`). Default true. */
  loop?: boolean;
  /** How long looking at a fix, and a second try at it, may hold it back once it passes its checks. */
  reviewLimits?: ReviewLimits;
  onProgress: (event: ChunkCodeEvent) => void;
  signal?: AbortSignal;
}

/**
 * Has the chunker write a different approach to a rejected chunk, commits it on `baseSha` (objects only), and checks
 * that it changes something, differs from every rejected attempt and passes setup, build and tests. A chunk sent back
 * to be fixed isn't written again: the chunker goes on from the code the user saw (see `chunkToFix`).
 * Problems go back to the chunker, up to `MAX_CHUNK_CODE_ROUNDS`. The line budget is best effort and never costs a
 * round: an oversized alternative that builds is kept, marked `overBudget`.
 * @throws NotTheCodeError when the chunker finds that a chunk sent back to be fixed works, and the cause is elsewhere.
 * @throws LarkCodeError when the chunker fails or no alternative passes after the last round.
 */
export async function writeAlternative(context: WriteAlternativeContext): Promise<CheckedAlternative> {
  const { chunker, git, baseSha, input, explorer, onProgress, signal } = context;
  const worktree = rememberingRuns(context.worktree, git, baseSha, input.chunk.verify);
  const toFix = await chunkToFix(git, input.chunk, baseSha);
  const prompt = toFix === undefined ? alternativePrompt : chunkFixPrompt(alternativePrompt, toFix);
  // The versions of a chunk the user has seen are settled; a fix isn't the time to change them.
  const latestVersion = toFix === undefined ? context.latestVersion : undefined;
  const writer = new FilesWriter(prompt, {
    provider: chunker,
    git,
    baseSha,
    worktree,
    explorer,
    loop: context.loop,
    latestVersion,
    onChecking: () => onProgress({ type: "chunk-building" }),
    signal,
  });
  let hasAskedForCurrentVersions = false;
  const crashWatch = new DependencyCrashWatch(context.latestVersion);
  let problems: AlternativePromptInput["problems"] = toFix && { previous: toFix, issues: [] };
  let failures: string[] = [];
  /** The checked attempt that got furthest, delivered when none passes, so a fix never just fails. */
  let furthest: { appliedSha: string; planChunk: PlanChunk; outcome: Extract<CheckOutcome, { ok: false }> } | undefined;
  /** Why LarkCode stopped early, when a package rather than the chunk's code was at fault. */
  let stopped: string | undefined;
  /** Whether `problems` came from a failed check, so the next round diagnoses it before writing the fix. */
  let needsDiagnosis = false;
  for (let round = 1; round <= MAX_CHUNK_CODE_ROUNDS; round++) {
    onProgress({ type: "chunk-rewriting", round });
    if (problems !== undefined && needsDiagnosis && writer.needsDiagnosis) {
      // As the chat does it: follow the error into the project, say what's wrong, then write the fix.
      const diagnosis = await diagnoseFailure(chunker, prompt, { ...input, problems }, { signal, explorer });
      if (diagnosis !== undefined) {
        narrate(diagnosisNote(diagnosis));
        problems = { ...problems, issues: [diagnosisIssue(diagnosis), ...problems.issues] };
      }
    }
    let value: AlternativeOutput;
    try {
      value = await writer.write({ ...input, problems });
    } catch (err) {
      // A fix round the model can't answer leaves the attempts already written: show the best of them.
      const reason = furthest === undefined ? undefined : fixRoundGaveUp(err);
      if (reason === undefined) throw err;
      narrate(reason);
      stopped = reason;
      break;
    }
    if (value.notTheCode !== undefined && round === 1) throw new NotTheCodeError(value.notTheCode);
    const missingFiles = await missingChatFileIssues(git.cwd, value.files);
    if (missingFiles.length > 0 && round < MAX_CHUNK_CODE_ROUNDS) {
      problems = { previous: value, issues: missingFiles };
      needsDiagnosis = false;
      continue;
    }
    const sha = await git.commitFiles({
      base: baseSha,
      files: value.files,
      deleted: value.deleted,
      message: `LarkCode: chunk ${input.chunk.id}`,
    });
    const lines = await git.chunkLines(baseSha, sha);
    const files = [...value.files.map((f) => f.path), ...(value.deleted ?? [])];
    const sizes = checkBudget([input.chunk], [lines], input.budget);
    const planChunk = withOverBudget(
      {
        ...input.chunk,
        // A fix leaves the chunk what it was: named after the fix, its commit would say nothing of all the rest.
        ...(toFix === undefined ? { title: value.title, intent: value.intent } : {}),
        files,
        estLines: lines.total,
      },
      sizes.oversize[0]?.limit,
    );
    const issues = [...sizes.empty];
    needsDiagnosis = false;
    if (issues.length === 0 && (await repeatsRejected(git, sha, input.chunk.attempts, files))) {
      issues.push(
        isFixing(input.chunk)
          ? "That is the code the user asked you to fix, unchanged. Fix the problem they found."
          : "That is the approach the user rejected. Write a different one.",
      );
    }
    // A looping model was told as it added them.
    hasAskedForCurrentVersions ||= writer.hasCheckedVersions;
    if (issues.length === 0 && !hasAskedForCurrentVersions && round < MAX_CHUNK_CODE_ROUNDS && latestVersion) {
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
          t`This alternative adds older releases than the current ones: ${outdatedList(outdated)}. I'm asking the chunker to start on the current versions instead.`,
        );
        issues.push(outdatedDependencyIssue(outdated));
      }
    }
    if (issues.length === 0) {
      onProgress({ type: "chunk-building" });
      const steps: CheckStep[] = ["setup", ...smokeSteps(await git.listFilesAt(sha))];
      let outcome = await worktree.run(sha, steps);
      // A crash inside a package may be a flake: one more run tells.
      if (!outcome.ok && outcome.step !== "setup" && findDependencyCrash(outcome.result.output) !== undefined) {
        outcome = await worktree.runAgain(sha, steps);
      }
      // A fix that changes a test may be about that very failure, so only then is an old one not excused.
      const canExcuse = !(isFixing(input.chunk) && files.some(isTestFile));
      let failure: string | undefined;
      if (!outcome.ok) {
        failure = canExcuse
          ? await newTestFailure(worktree, { sha: baseSha, files: await git.listFilesAt(baseSha) }, outcome)
          : describeFailure(outcome);
      }
      if (outcome.ok || failure === undefined) {
        if (!outcome.ok) reportPreExisting(outcome, onProgress);
        if (sizes.oversize.length > 0) {
          onProgress({ type: "chunk-oversize", chunks: sizes.oversize, message: oversizeWarning(sizes.oversize) });
        }
        return { appliedSha: sha, planChunk };
      }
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
          furthest = { appliedSha: sha, planChunk, outcome };
          break;
        }
        if (verdict.issue !== undefined) issues.push(verdict.issue);
      }
      issues.push(`After this chunk ${smokeProblem(outcome)}. ${failure}`);
      needsDiagnosis = true;
      const order = ["setup", "build", "test"];
      if (furthest === undefined || order.indexOf(outcome.step) >= order.indexOf(furthest.outcome.step)) {
        furthest = { appliedSha: sha, planChunk, outcome };
      }
    }
    onProgress({ type: "chunk-rewrite-failed", round, issues });
    failures = issues;
    problems = { previous: value, issues };
  }
  if (furthest !== undefined) {
    onProgress({
      type: "chunk-unchecked",
      message:
        (stopped === undefined
          ? t`This version still fails its checks after ${MAX_CHUNK_CODE_ROUNDS} attempts, so `
          : t`${stopped}\nSo `) +
        t`LarkCode is showing the attempt that got furthest instead of stopping. ` +
        (stopped === undefined ? `${failureSummary(furthest.outcome)}. ` : "") +
        t`Ask in the chat to fix it (it can read the error and the project), or reject the chunk and say what's wrong.`,
    });
    return { appliedSha: furthest.appliedSha, planChunk: furthest.planChunk, isFailing: true };
  }
  throw new LarkCodeError(
    t`No alternative to chunk ${input.chunk.id} passed LarkCode's checks after ${MAX_CHUNK_CODE_ROUNDS} attempts:\n${failures.map((i) => `  - ${i}`).join("\n")}\nRun "larkcode next" to try again, or "larkcode back" to return to the previous chunk.`,
  );
}

/**
 * `writeAlternative` for a chunk sent back to be fixed, whose screen `review` then looks at. What it finds goes back to
 * the chunker once, as another fix on top of this one. A second try that fails its checks or has more wrong with it is
 * dropped, and the user hears what is still open.
 */
export async function writeReviewedFix(
  context: WriteAlternativeContext,
  review: FixReviewer,
): Promise<CheckedAlternative> {
  const first = await writeAlternative(context);
  if (first.isFailing) return first;
  const limit = new ReviewLimit(context.reviewLimits ?? REVIEW_LIMITS, context.signal);
  context.worktree.limitTo(limit.signal);
  limit.start();
  limit.onlyDesignLeft();
  try {
    return await lookedAt({ ...context, signal: limit.signal }, first, { review, limit });
  } finally {
    limit.stop();
    context.worktree.limitTo(undefined);
  }
}

/** `first`, or the second try at it when `review` finds something wrong on the screen and the time allows one. */
async function lookedAt(
  context: WriteAlternativeContext,
  first: CheckedAlternative,
  { review, limit }: { review: FixReviewer; limit: ReviewLimit },
): Promise<CheckedAlternative> {
  const { git, baseSha, input, onProgress, signal } = context;
  const { chunk } = input;
  const sentBack = chunk.attempts.at(-1);
  if (sentBack === undefined) return first;
  const lookAt = async ({ appliedSha }: CheckedAlternative, stop = signal) =>
    review(appliedSha, await filesOf(git, baseSha, appliedSha), stop);
  const issues = await limit.firstLook((stop) => lookAt(first, stop));
  if (issues === undefined) {
    narrate(t`Comparing the screen before and after the fix took too long, so try the fix yourself.`);
    return first;
  }
  if (issues.length === 0) return first;
  const listed = (found: readonly string[]) => found.map((issue) => `- ${issue}`).join("\n");
  narrate(t`I compared the screen before and after the fix, and it isn't right yet:\n${listed(issues)}`);
  const reason =
    `${sentBack.reason ?? "(no reason given)"}\n\nYour fix for that is in the files above. LarkCode opened the screen ` +
    `as the user saw it and with your fix, and it isn't right yet:\n${listed(issues)}`;
  const again: PlanChunk = { ...chunk, attempts: [...chunk.attempts, { ...sentBack, reason, sha: first.appliedSha }] };
  try {
    const second = await writeAlternative({
      ...context,
      input: { ...input, chunk: again },
      // Its failure isn't shown, so the user shouldn't hear that it is.
      onProgress: (event) => event.type !== "chunk-unchecked" && onProgress(event),
    });
    const left = second.isFailing ? issues : await lookAt(second);
    const isBetter = !second.isFailing && left.length <= issues.length;
    const open = isBetter ? left : issues;
    if (!isBetter) narrate(t`A second try at the fix was no better, so I kept the first.`);
    if (open.length > 0) narrate(t`Still open after the fix, so have a look at it yourself:\n${listed(open)}`);
    return isBetter ? { ...second, planChunk: { ...second.planChunk, attempts: chunk.attempts } } : first;
  } catch (err) {
    if (!limit.isUp && (!(err instanceof LarkCodeError) || signal?.aborted)) throw err;
    narrate(t`A second try at the fix couldn't be finished, so I kept the first. Still open:\n${listed(issues)}`);
    return first;
  }
}

/** The files a chunk's commit has that its base doesn't, or has differently. */
async function filesOf(git: GitHelper, baseSha: string, sha: string): Promise<FileContent[]> {
  const paths = (await git.changedFiles(baseSha, sha, ["."])).filter((path) => !isLockfile(path));
  const files = await Promise.all(paths.map(async (path) => ({ path, content: await git.tryShowFile(sha, path) })));
  return files.flatMap(({ path, content }) => (content === undefined ? [] : [{ path, content }]));
}

/**
 * Whether commit `sha` has, in `files`, exactly the code of one of the rejected attempts (their files plus `files`
 * read the same in both commits). Attempts recorded without a commit can't be compared and never match.
 */
export async function repeatsRejected(
  git: GitHelper,
  sha: string,
  attempts: readonly Attempt[],
  files: readonly string[],
): Promise<boolean> {
  for (const attempt of attempts) {
    if (attempt.sha === undefined) continue;
    const attemptFiles = (await git.changedFiles(`${attempt.sha}^`, attempt.sha, ["."])).filter((f) => !isLockfile(f));
    const paths = [...new Set([...files, ...attemptFiles])];
    if (!(await git.hasChanges(attempt.sha, sha, paths))) return true;
  }
  return false;
}
