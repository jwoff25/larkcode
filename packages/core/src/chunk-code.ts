import type { ModelProvider } from "@larkcode/providers";
import { type Budget, fileKind, isTestFile, type PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { narrate } from "./activity.js";
import { notTheCodeField } from "./bug-hunt.js";
import { missingChatFileIssues } from "./chat-files.js";
import {
  type CheckOutcome,
  type CheckStep,
  type CheckWorktree,
  compareWithBase,
  describeFailure,
  failureSummary,
  isDependencyManifest,
  rememberingRuns,
  smokeProblem,
  smokeSteps,
} from "./checks.js";
import { type FileChangeRules, type FilesPrompt, LOOP_FILE_RULES } from "./chunk-loop.js";
import { checkBudget, chunkLineLimit, lineBudgetLine, type OversizeChunk, oversizeWarning } from "./chunk-plan.js";
import { CODE_CRAFT_RULES } from "./code-craft.js";
import { type DependencyCrash, DependencyCrashWatch, findDependencyCrash } from "./dependency-crash.js";
import {
  type LatestVersionLookup,
  manifestRequirements,
  outdatedAddedDependencies,
  outdatedDependencyIssue,
  outdatedList,
} from "./dependency-versions.js";
import { renderDesignCode } from "./design-code.js";
import { isEnvFile } from "./env-files.js";
import { LarkCodeError } from "./errors.js";
import { refineUniquePaths } from "./file-content.js";
import { FILE_CHANGES_RULE, FileChangeSchema, type FilesReply, type WithWholeFiles } from "./file-edits.js";
import { FilesWriter } from "./files-writer.js";
import { diagnoseFailure, diagnosisIssue, diagnosisNote, type FixDiagnosis, fixRoundGaveUp } from "./fix-diagnosis.js";
import { isGeneratedPath, isLockfile } from "./generated-files.js";
import type { GitHelper } from "./git.js";
import type { LoopSpending } from "./loop-spending.js";
import type { ProjectExplorer } from "./project-tools.js";
import { isPrivatePath, renderCurrentFile, renderFile } from "./snapshot.js";
import { type UnusedSupport, unusedSupport, unusedSupportIssues } from "./support-usage.js";
import { undeclaredPackageIssues, undeclaredPackages } from "./undeclared-packages.js";
import { unwiredFileIssues, unwiredFilesInCommit, unwiredWarning } from "./wiring.js";

/** How many times the chunker may rewrite a chunk before LarkCode gives up: the first try plus two fixes. */
export const MAX_CHUNK_CODE_ROUNDS = 3;

/** The longest diff of the user's departures from the plan that goes into a prompt; the rest is cut. */
export const MAX_DEPARTURE_DIFF_CHARS = 20_000;

/** The chunker's reply for one chunk: each file it changes, as small edits or whole. */
export interface ChunkCodeReply extends FilesReply {
  /** On a fix: what the chunker found the failure's cause to be, before it changed anything. */
  diagnosis?: string;
}

/** A `ChunkCodeReply` with its edits applied: the full new contents of each file, and the files taken out. */
export type ChunkCodeOutput = WithWholeFiles<ChunkCodeReply>;

/** Tells the chunker what to do about the project's existing tests, which run after every chunk. */
export const EXISTING_TESTS_RULE =
  "LarkCode runs all the project's tests after the chunk, not only the chunk's own. When one fails because the chunk " +
  "is meant to change the behaviour it checks, update that test, even in a file the chunk doesn't list. Otherwise the " +
  "chunk broke something: fix the code. Never delete, skip or loosen a test to make it pass.";

/** The test files among `paths`, which any chunk may update (see `EXISTING_TESTS_RULE`). */
export function existingTests(paths: readonly string[]): string[] {
  return paths.filter((path) => isTestFile(path) && !isGeneratedPath(path) && !isPrivatePath(path));
}

/**
 * Whether a chunk may change `path` although its plan entry doesn't list it: a dependency manifest such as
 * `package.json` or `requirements.txt` (never a lockfile), so a chunk whose code imports a new package can add it.
 * Without this the chunker argued with itself over code that can't build, and burned a round on the rejected file.
 */
export function isDependencyFileForAnyChunk(path: string): boolean {
  return isDependencyManifest(path) && !isGeneratedPath(path);
}

/**
 * Whether `path` is a tool's settings file (tsconfig.json, next.config.ts, vite.config.ts, .eslintrc, setup.cfg, ...)
 * that any chunk may change, so a fix can repair the build's configuration rather than only the chunk's code. Never an
 * env file, a generated file or one inside a dot-folder such as .github or .harness.
 */
export function isToolConfigFile(path: string): boolean {
  const folders = path.split("/").slice(0, -1);
  return (
    fileKind(path) === "config" &&
    !folders.some((folder) => folder.startsWith(".")) &&
    !isEnvFile(path) &&
    !isGeneratedPath(path)
  );
}

/** Tells the chunker which files beyond the chunk's own it may change. */
export const DEPENDENCY_FILE_RULE =
  "If the chunk's code needs a package the project doesn't have yet, add it to the project's dependency manifest " +
  "(such as package.json, pyproject.toml, requirements.txt, go.mod or Cargo.toml) too: that file may change in any " +
  "chunk. Give a new package its newest release's version, not an older one you remember. A tool's config file " +
  "(such as tsconfig.json, next.config.ts or vite.config.ts) may change in any chunk too. Never write a lockfile.";

/**
 * The rewrite's output schema for one plan chunk: files as edits or whole, each one the chunk lists, a dependency
 * manifest, a test in `tests` (see `EXISTING_TESTS_RULE`), or one of `wiringFiles` (existing program files the chunk
 * may change to wire its new code in). With `anyFile` (a small
 * change done in one chunk), any project file but LarkCode's own, git's and generated ones.
 */
export function chunkCodeOutputSchema(
  allowedFiles: readonly string[],
  wiringFiles: readonly string[] = [],
  options: ChunkPathOptions = {},
): z.ZodType<ChunkCodeReply> {
  const pathProblem = chunkPathRule(allowedFiles, wiringFiles, options);
  return z.strictObject({
    diagnosis: z.string().optional(),
    files: z
      .array(FileChangeSchema)
      .min(1)
      .superRefine(refineUniquePaths)
      .superRefine((files, ctx) => {
        files.forEach((file, i) => {
          const message = pathProblem(file.path);
          if (message !== undefined) ctx.addIssue({ code: "custom", path: [i, "path"], message });
        });
      }),
  });
}

/** Which files a chunk may change beyond the ones it lists: `tests`, or with `anyFile` nearly all. */
export interface ChunkPathOptions {
  anyFile?: boolean;
  tests?: readonly string[];
}

/**
 * Whether `path` is the `__init__.py` of a folder one of `files` is in. Python can't import from a new folder without
 * it, and plans tend to forget it.
 */
function isPackageMarkerFor(path: string, files: readonly string[]): boolean {
  const folder = /^(.+\/)__init__\.py$/.exec(path)?.[1];
  return folder !== undefined && files.some((file) => file.endsWith(".py") && file.startsWith(folder));
}

/** Says why a chunk may not change a path, or undefined when it may (see `chunkCodeOutputSchema`). */
export function chunkPathRule(
  allowedFiles: readonly string[],
  wiringFiles: readonly string[],
  { anyFile = false, tests = [] }: ChunkPathOptions,
): (path: string) => string | undefined {
  const allowed = new Set([...allowedFiles, ...wiringFiles, ...tests]);
  return (path) => {
    // Even when the plan lists it: written by hand it costs minutes, and is wrong.
    if (isLockfile(path)) return `${path} is updated by LarkCode from the dependency manifest: change only that`;
    if (anyFile) {
      return isPrivatePath(path) || isGeneratedPath(path)
        ? `${path} is generated or belongs to LarkCode or git, so a chunk can't change it`
        : undefined;
    }
    if (allowed.has(path) || isDependencyFileForAnyChunk(path) || isToolConfigFile(path)) return undefined;
    if (isPackageMarkerFor(path, allowedFiles)) return undefined;
    return (
      `${path} isn't one of this chunk's files (${allowedFiles.join(", ")})` +
      (wiringFiles.length > 0 ? ", an existing program file" : "") +
      (tests.length > 0 ? ", an existing test" : "") +
      ", a dependency manifest or a tool's config file"
    );
  };
}

/** What sets a chunk's own files apart in a loop: only they may be deleted or written over whole. */
export function ownFileRules(
  files: readonly string[],
): Pick<FilesPrompt<unknown, ChunkCodeReply>["loop"], "deleteProblem" | "isOwnFile"> {
  // A chunk with any of these may need to change them freely, whether or not its plan lists them.
  const isOwnFile = (path: string) =>
    files.includes(path) || isDependencyFileForAnyChunk(path) || isToolConfigFile(path);
  return {
    isOwnFile,
    deleteProblem: (path) =>
      files.includes(path) || isToolConfigFile(path)
        ? undefined
        : `${path} isn't one of this chunk's files, so it can't be deleted here`,
  };
}

/** How a chunk's prompt has the model work: in one reply, or in a loop with tools. */
export const REPLY_FILE_RULES: FileChangeRules = {
  change: FILE_CHANGES_RULE,
  nothingToDo: "return the chunk's files with empty `edits`",
};

/** What a looping model says when it finishes a chunk. */
export const FinishChunkSchema = z.strictObject({
  diagnosis: z.string().optional().describe("Only after fixing a failure: what had caused it, in a sentence or two"),
});

/** The same for a chunk that is a fix the user asked for, which may turn out to need no change. */
export const FinishFixSchema = FinishChunkSchema.extend({ notTheCode: notTheCodeField });

/** A file as it is now and as the plan expected to leave it after this chunk; undefined means it doesn't exist. */
export interface ChunkFileState {
  path: string;
  current: string | undefined;
  planned: string | undefined;
}

/** Input to the chunk-rewrite prompt. */
export interface ChunkCodePromptInput {
  spec: string;
  /** The HLD's mocks (see `splitDesignCode`); unset or "" without any. */
  designCode?: string;
  conventions: string;
  chunk: PlanChunk;
  files: readonly ChunkFileState[];
  /** How the project differs from what the plan expected before this chunk: a unified diff, expected → actual. */
  departures: string;
  budget: Budget;
  /** Set on a retry: the previous attempt and what was wrong with it. */
  problems?: ChunkProblems;
}

/**
 * The chunker's prompt for rewriting one chunk on top of the user's own changes. `existingPaths` are the project's
 * files before the chunk: the chunker may update the tests among them.
 */
export function chunkCodePrompt(
  chunk: PlanChunk,
  existingPaths: readonly string[] = [],
): FilesPrompt<ChunkCodePromptInput, ChunkCodeReply> {
  const tests = existingTests(existingPaths);
  const system = (rules: FileChangeRules) =>
    "You are the chunker in LarkCode, a coding harness that delivers a planned implementation to a human in " +
    "small chunks, each reviewed before the next.\n\n" +
    "The user has changed the project since the plan was made, so the planned code for this chunk may no longer " +
    "fit. Write this chunk's code on top of the project as it is now. Rules:\n" +
    "- The user's changes win. Keep them, follow their style and naming, and never undo them.\n" +
    "- Do what the chunk's intent says, using the planned contents as your guide, adapted to the real code.\n" +
    `- ${rules.change}\n` +
    "- Only change the chunk's files. Stay within the line budget, and leave the project building.\n" +
    `- ${EXISTING_TESTS_RULE}\n` +
    `- ${DEPENDENCY_FILE_RULE}\n` +
    "- Follow the conventions the user's edits taught.\n" +
    `- If the project already does everything the intent asks, ${rules.nothingToDo}.\n\n` +
    CODE_CRAFT_RULES;
  return {
    role: "chunker",
    name: "chunk_code",
    system: system(REPLY_FILE_RULES),
    schema: chunkCodeOutputSchema(chunk.files, [], { tests }),
    loop: {
      system: system(LOOP_FILE_RULES),
      finish: FinishChunkSchema,
      pathProblem: chunkPathRule(chunk.files, [], { tests }),
      ...ownFileRules(chunk.files),
    },
    render: (input) => renderChunkCodeMessages(input),
  };
}

function renderChunkCodeMessages(input: ChunkCodePromptInput): { role: "user" | "assistant"; content: string }[] {
  const { spec, designCode, conventions, chunk, files, departures, budget, problems } = input;
  const limit = chunkLineLimit(chunk, budget);
  const parts = [
    `Approved spec:\n${spec}`,
    ...renderDesignCode(designCode),
    `Conventions:\n${conventions}`,
    `This chunk (${chunk.id}): ${chunk.title}\nIntent: ${chunk.intent}\nFiles: ${chunk.files.join(", ")}\n` +
      lineBudgetLine(limit),
    `How the project differs from what the plan expected before this chunk (expected → actual):\n${truncateDiff(departures)}`,
    ...chunk.attempts.map(
      (attempt) =>
        `The user rejected this approach for the chunk; don't repeat it: ${attempt.summary} (${attempt.reason ?? "no reason given"})`,
    ),
    ...files.flatMap((file) => [
      file.current === undefined ? `${file.path} doesn't exist yet.` : renderCurrentFile(file.path, file.current),
      ...(isGeneratedPath(file.path) ? [] : [renderPlannedFile(file)]),
    ]),
  ];
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: parts.join("\n\n") }];
  if (!problems) return messages;
  return [
    ...messages,
    { role: "assistant", content: JSON.stringify(problems.previous) },
    {
      role: "user",
      content: `That chunk didn't pass LarkCode's checks:\n${problems.issues.map((i) => `- ${i}`).join("\n")}\n\n${RETURN_FIXED_FILES}`,
    },
  ];
}

function renderPlannedFile({ path, planned }: ChunkFileState): string {
  if (planned === undefined) return `The plan doesn't create ${path} in this chunk.`;
  return `Planned after this chunk:\n${renderFile(path, planned)}`;
}

/** A diff cut to `MAX_DEPARTURE_DIFF_CHARS` for a prompt, saying where it was cut. */
export function truncateDiff(text: string): string {
  if (text.length <= MAX_DEPARTURE_DIFF_CHARS) return text;
  return `${text.slice(0, MAX_DEPARTURE_DIFF_CHARS)}\n[... diff cut at ${MAX_DEPARTURE_DIFF_CHARS} characters]`;
}

/** Progress reported while a chunk is rewritten or written just in time. */
export type ChunkCodeEvent =
  | { type: "chunk-rewriting"; round: number }
  | { type: "chunk-building" }
  | { type: "chunk-rewrite-failed"; round: number; issues: string[] }
  /** The kept attempt has chunks over the line budget; `message` says which, for the user. */
  | { type: "chunk-oversize"; chunks: OversizeChunk[]; message: string }
  /**
   * No attempt both built and used every type and constant it added, so LarkCode kept the last one that built;
   * `message` says what arrived early, for the user.
   */
  | { type: "chunk-unused-support"; message: string }
  /**
   * No attempt both built and wired its new code into the program, so LarkCode kept the last one that built; `message`
   * says which files nothing uses yet, for the user.
   */
  | { type: "chunk-unwired"; message: string }
  /**
   * The kept attempt fails a check that the project already failed the same way before the chunk, so LarkCode didn't
   * count it against the chunk; `message` says which, for the user.
   */
  | { type: "chunk-preexisting-failure"; message: string }
  /**
   * No attempt passed its checks, so LarkCode delivered the one that got furthest rather than stop; `message` names
   * the failing check and its error, for the user to fix (in the chat, or by rejecting the chunk).
   */
  | { type: "chunk-unchecked"; message: string }
  /** A fix changed nothing, as the code isn't at fault; `message` says what is and what to do, for the user. */
  | { type: "fix-not-the-code"; message: string };

/** What `rewriteChunk` needs. */
export interface RewriteChunkContext {
  chunker: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  /** The snapshot the chunk applies to. */
  baseSha: string;
  input: Omit<ChunkCodePromptInput, "problems">;
  /** Looks up packages' current versions, so a chunk that adds one at an old major version is sent back once. */
  latestVersion?: LatestVersionLookup;
  /** Whether a model that can may write the chunk in a loop (see `FilesWriter`). Default true. */
  loop?: boolean;
  onProgress: (event: ChunkCodeEvent) => void;
  signal?: AbortSignal;
}

/**
 * Has the chunker rewrite one chunk on top of the real code, commits the result on `baseSha` (objects only), and
 * checks it against the line budget and the setup and build commands. Problems go back to the chunker, up to
 * `MAX_CHUNK_CODE_ROUNDS`. The line budget is best effort and never costs a round: an oversized rewrite that builds is
 * kept, with a `chunk-oversize` event. Returns the commit, which is `baseSha`'s tree unchanged when the chunker found the
 * project already does what the chunk asks.
 * @throws LarkCodeError when the chunker fails or no rewrite passes after the last round.
 */
export async function rewriteChunk(context: RewriteChunkContext): Promise<string> {
  const { input } = context;
  return writeCheckedChunk({
    ...context,
    chunk: input.chunk,
    budget: input.budget,
    prompt: chunkCodePrompt(input.chunk, await context.git.listFilesAt(context.baseSha)),
    rounds: MAX_CHUNK_CODE_ROUNDS,
    supportCheck: "off",
    failure: (failures) =>
      `Chunk ${input.chunk.id} couldn't be rewritten to fit your changes after ${MAX_CHUNK_CODE_ROUNDS} attempts:\n` +
      `${failures.map((i) => `  - ${i}`).join("\n")}\n` +
      `Run "larkcode next" to try again, or "larkcode back" to return to the previous chunk.`,
  });
}

/** A previous attempt at a chunk and what was wrong with it, for the retry. */
export interface ChunkProblems {
  previous: ChunkCodeOutput;
  issues: readonly string[];
}

/** What `writeCheckedChunk` needs: one chunk, the prompt that writes it, and how hard to check it. */
export interface CheckedChunkContext<TInput extends { problems?: ChunkProblems }> {
  chunker: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  baseSha: string;
  chunk: PlanChunk;
  budget: Budget;
  prompt: FilesPrompt<TInput, ChunkCodeReply>;
  input: Omit<TInput, "problems">;
  rounds: number;
  /**
   * `retry` also sends back any type, enum or SCREAMING_CASE constant the chunk adds that its code doesn't use (see
   * `unusedSupport`), and any new code file nothing in the project uses (see `unwiredFiles`), so the user can try
   * every chunk by hand; when no attempt both builds and passes those, the last attempt that built is kept with a
   * `chunk-unused-support` or `chunk-unwired` event. `off` checks only the build.
   */
  supportCheck: "retry" | "off";
  /** The error to throw when no attempt builds, from the last round's problems (see `keepFailing`). */
  failure: (failures: readonly string[]) => string;
  /**
   * When no attempt passes, return the one that got furthest (setup, then build, then tests) with a `chunk-unchecked`
   * event rather than throw, so a chunk never just fails: the user sees the code and its error, and can have it fixed.
   * Default true; off for a fix to a chunk that already passed (the design review's), which falls back to that chunk.
   */
  keepFailing?: boolean;
  /** Lets the chunker look at project files the request leaves out. */
  explorer?: ProjectExplorer;
  /** Set to fix an earlier attempt: the first round already sends it back with these problems. */
  problems?: ChunkProblems;
  /** Looks up packages' current versions, so a chunk that adds one at an old major version is sent back once. */
  latestVersion?: LatestVersionLookup;
  /** Whether a model that can may write the chunk in a loop (see `FilesWriter`). Default true. */
  loop?: boolean;
  /** What the chunk has cost step by step so far, when it is written in more than one go (see `LoopSpending`). */
  spending?: LoopSpending;
  /** Set to go on with the writing an earlier call did, rather than start afresh. */
  writing?: ChunkWriting<TInput>;
  onProgress: (event: ChunkCodeEvent) => void;
  signal?: AbortSignal;
}

/** A chunk that passed its checks: its commit and the chunker's files. */
export interface CheckedChunk {
  sha: string;
  output: ChunkCodeOutput;
  /** True when no attempt passed its checks and this is the one that got furthest. */
  isFailing?: true;
}

/**
 * The write-commit-check loop behind every chunk the chunker writes: asks for the chunk's files, commits them on
 * `baseSha` (objects only), then checks them (support usage when asked, then the setup, build and, once the
 * project has tests, test commands). Problems go back to the chunker for up to `rounds` attempts. Returns the commit,
 * which is `baseSha`'s tree unchanged when the chunker found the project already does what the chunk asks.
 * @throws LarkCodeError when the chunker fails or no attempt builds after the last round.
 */
export async function writeCheckedChunk<TInput extends { problems?: ChunkProblems }>(
  context: CheckedChunkContext<TInput>,
): Promise<string> {
  return (await writeCheckedChunkFiles(context)).sha;
}

/** What writes and checks a chunk. Kept between calls, the model goes on in the same conversation (see `FilesWriter`). */
export interface ChunkWriting<TInput extends { problems?: ChunkProblems }> {
  writer: FilesWriter<TInput, ChunkCodeReply>;
  worktree: ReturnType<typeof rememberingRuns>;
}

/** Sets up the writing of the chunk `context` describes. */
export function startWriting<TInput extends { problems?: ChunkProblems }>(
  context: CheckedChunkContext<TInput>,
): ChunkWriting<TInput> {
  const { chunker, git, baseSha, prompt, explorer, loop, spending, problems, latestVersion, onProgress, signal } =
    context;
  const worktree = rememberingRuns(context.worktree, git, baseSha, context.chunk.verify);
  const writer = new FilesWriter(prompt, {
    provider: chunker,
    git,
    baseSha,
    worktree,
    explorer,
    loop,
    spending,
    latestVersion: problems === undefined ? latestVersion : undefined,
    onChecking: () => onProgress({ type: "chunk-building" }),
    signal,
  });
  return { writer, worktree };
}

/** `writeCheckedChunk`, returning the chunker's files with the commit. */
export async function writeCheckedChunkFiles<TInput extends { problems?: ChunkProblems }>(
  context: CheckedChunkContext<TInput>,
): Promise<CheckedChunk> {
  const { chunker, git, baseSha, chunk, budget, prompt, input, rounds, explorer, onProgress, signal } = context;
  const { writer, worktree } = context.writing ?? startWriting(context);
  // A fix to an earlier attempt (the design review's) leaves the dependencies that attempt already settled alone.
  let hasAskedForCurrentVersions = context.problems !== undefined;
  const crashWatch = new DependencyCrashWatch(context.latestVersion);
  /** The failed attempt that got furthest, delivered when none passes (see `keepFailing`). */
  let furthest: FailedAttempt | undefined;
  /** Why LarkCode stopped early, when a package rather than the chunk's code was at fault. */
  let stopped: string | undefined;
  let problems: ChunkProblems | undefined = context.problems;
  let failures: string[] = [];
  /** Whether the chunker has already been asked to fix a setup (install) command the project failed before it. */
  let hasAskedForSetupFix = false;
  /** Whether any attempt got past the setup command, so a later setup failure is the chunk's doing. */
  let hasSetupPassed = false;
  /** The last attempt that built but left support code unused or new code unwired, kept if no later one does better. */
  let builtWithUnused:
    | { sha: string; output: ChunkCodeOutput; unused: UnusedSupport[]; unwired: string[]; preExisting?: FailedCheck }
    | undefined;
  /** Whether `problems` came from a failed check, so the next round diagnoses it before writing the fix. */
  let needsDiagnosis = false;
  for (let round = 1; round <= rounds; round++) {
    onProgress({ type: "chunk-rewriting", round });
    let diagnosis: FixDiagnosis | undefined;
    if (problems !== undefined && needsDiagnosis && writer.needsDiagnosis) {
      // As the chat does it: follow the error into the project, say what's wrong, then write the fix.
      diagnosis = await diagnoseFailure(chunker, prompt, { ...input, problems } as TInput, { signal, explorer });
      if (diagnosis !== undefined) {
        narrate(diagnosisNote(diagnosis));
        problems = { ...problems, issues: [diagnosisIssue(diagnosis), ...problems.issues] };
      }
    }
    let value: ChunkCodeOutput;
    try {
      value = await writer.write({ ...input, problems } as TInput);
    } catch (err) {
      // A fix round the model can't answer leaves the attempts already written: show the best of them.
      const reason = furthest !== undefined || builtWithUnused !== undefined ? fixRoundGaveUp(err) : undefined;
      if (reason === undefined) throw err;
      narrate(reason);
      stopped = reason;
      break;
    }
    if (problems !== undefined && diagnosis === undefined && value.diagnosis) {
      narrate(`The chunker's diagnosis: ${value.diagnosis}`);
    }
    const missingFiles = await missingChatFileIssues(git.cwd, value.files);
    if (missingFiles.length > 0 && round < rounds) {
      problems = { previous: value, issues: missingFiles };
      needsDiagnosis = false;
      continue;
    }
    const { files, deleted } = value;
    const sha = await git.commitFiles({ base: baseSha, files, deleted, message: `LarkCode: chunk ${chunk.id}` });
    const lines = await git.chunkLines(baseSha, sha);
    // No change means the project already has the chunk's code: the caller skips the chunk.
    if (lines.total === 0) {
      if (value.notTheCode !== undefined) onProgress({ type: "fix-not-the-code", message: value.notTheCode });
      return { sha, output: value };
    }
    const sizes = checkBudget([chunk], [lines], budget);
    const changed = await Promise.all(
      value.files.map(async (file) => ({
        path: file.path,
        before: await git.tryShowFile(baseSha, file.path),
        after: file.content,
      })),
    );
    const unused = context.supportCheck === "retry" ? unusedSupport(changed) : [];
    const paths = await git.listFilesAt(sha);
    const unwired =
      context.supportCheck === "retry"
        ? await unwiredFilesInCommit(
            git,
            { baseSha, sha, paths },
            changed.flatMap((file) => (file.before === undefined ? [{ path: file.path, content: file.after }] : [])),
          )
        : [];
    // Checked without installing anything, so it holds even when the install fails and the build can't run.
    const undeclared = undeclaredPackageIssues(
      await undeclaredPackages(changed, (path) => git.tryShowFile(sha, path), paths),
    );
    // A looping model was told as it added them.
    hasAskedForCurrentVersions ||= writer.hasCheckedVersions;
    // Before any check runs: a chunk built on an old release can fail in ways no change to its code fixes.
    if (!hasAskedForCurrentVersions && round < rounds && context.latestVersion !== undefined) {
      hasAskedForCurrentVersions = true;
      const outdated = await outdatedAddedDependencies(changed, context.latestVersion);
      if (outdated.length > 0) {
        narrate(
          `This chunk adds older releases than the current ones: ${outdatedList(outdated)}. ` +
            "I'm asking the chunker to start on the current versions instead.",
        );
        problems = { previous: value, issues: [outdatedDependencyIssue(outdated), ...undeclared] };
        needsDiagnosis = false;
        continue;
      }
    }
    onProgress({ type: "chunk-building" });
    const steps: CheckStep[] = ["setup", ...smokeSteps(paths)];
    let outcome = await worktree.run(sha, steps);
    // A crash inside a package may be a flake (a font or schema it downloads, say): one more run tells.
    const firstCrash = outcome.ok || outcome.step === "setup" ? undefined : findDependencyCrash(outcome.result.output);
    if (firstCrash !== undefined) {
      const again = await worktree.runAgain(sha, steps);
      if (again.ok) {
        narrate(
          `The checks crashed inside ${firstCrash.name} the first time but passed when run again, so that was a ` +
            "flaky failure in the package, not this chunk's code.",
        );
      }
      outcome = again;
    }
    const crash = outcome.ok || outcome.step === "setup" ? undefined : findDependencyCrash(outcome.result.output);
    // A failure the project already had isn't this chunk's to fix: asking again only burns a round.
    const comparison = outcome.ok
      ? undefined
      : await compareWithBase(worktree, { sha: baseSha, files: await git.listFilesAt(baseSha) }, outcome);
    // Once an attempt's install has passed, a later one that fails it broke it (by dropping a dependency fix, say):
    // that failure is the chunk's, not the project's.
    const breaksSetup = !outcome.ok && outcome.step === "setup" && hasSetupPassed;
    const preExisting = !outcome.ok && comparison?.kind === "pre-existing" && !breaksSetup ? outcome : undefined;
    if (outcome.ok || outcome.step !== "setup") hasSetupPassed = true;
    // An install that already failed means nothing was built or tested. It is usually a version conflict in the
    // manifest, which a chunk may change, so the chunker gets one round to fix it rather than the chunk going out
    // unchecked. Only once: a failure it can't fix (no network, a missing tool) is the user's to see.
    if (preExisting?.step === "setup" && !hasAskedForSetupFix && round < rounds) {
      hasAskedForSetupFix = true;
      narrate(
        `${failureSummary(preExisting)}. It failed before this chunk too, so nothing could be built or tested. ` +
          "I'm asking the chunker to fix the dependencies as part of this chunk.",
      );
      problems = { previous: value, issues: [setupFixRequest(preExisting), ...undeclared] };
      needsDiagnosis = true;
      continue;
    }
    const passes = (outcome.ok || preExisting !== undefined) && undeclared.length === 0;
    if (passes && unused.length === 0 && unwired.length === 0) {
      reportOversize(sizes.oversize, onProgress);
      reportPreExisting(preExisting, onProgress);
      return { sha, output: value };
    }
    const verdict =
      crash !== undefined && !outcome.ok && preExisting === undefined
        ? await crashWatch.judge(outcome, crash, requirementFor(changed, crash))
        : undefined;
    if (verdict?.stop !== undefined) {
      narrate(verdict.note);
      stopped = verdict.stop;
      furthest = furthestOf(furthest, { sha, output: value, outcome });
      break;
    }
    if (verdict !== undefined) narrate(verdict.note);
    const issues = [
      ...undeclared,
      ...(verdict?.issue === undefined ? [] : [verdict.issue]),
      ...(outcome.ok || preExisting
        ? passes
          ? [...unusedSupportIssues(unused), ...unwiredFileIssues(unwired)]
          : []
        : [
            breaksSetup
              ? `After this chunk the setup command fails, though it passed with an earlier attempt's dependency ` +
                `changes: keep them. ${describeFailure(outcome)}`
              : `After this chunk ${smokeProblem(outcome)}. ` +
                describeFailure(outcome, comparison?.kind === "added" ? comparison.lines : undefined),
          ]),
    ];
    if (passes) builtWithUnused = { sha, output: value, unused, unwired, preExisting };
    else furthest = furthestOf(furthest, { sha, output: value, outcome, issue: issues[0] });
    if (round < rounds)
      narrate(retryNote(round, { undeclared: undeclaredNames(undeclared), unused, unwired, outcome, preExisting }));
    // Its size isn't mentioned: one chunk can't split itself, and cutting working code to fit costs more than it saves.
    onProgress({ type: "chunk-rewrite-failed", round, issues });
    failures = issues;
    problems = { previous: value, issues };
    // A check failed, or the build left code unused or unwired: worth a look at the project before the fix.
    needsDiagnosis = true;
  }
  if (builtWithUnused !== undefined) {
    if (builtWithUnused.unused.length > 0) {
      const names = builtWithUnused.unused.map((u) => u.name).join(", ");
      onProgress({
        type: "chunk-unused-support",
        message: `This chunk adds ${names} before any of its code uses ${builtWithUnused.unused.length === 1 ? "it" : "them"}; LarkCode kept it because it builds.`,
      });
    }
    if (builtWithUnused.unwired.length > 0) {
      onProgress({ type: "chunk-unwired", message: unwiredWarning(builtWithUnused.unwired) });
    }
    reportPreExisting(builtWithUnused.preExisting, onProgress);
    return { sha: builtWithUnused.sha, output: builtWithUnused.output };
  }
  if (furthest !== undefined && context.keepFailing !== false) {
    const error = furthest.outcome.ok ? (furthest.issue ?? "").split("\n")[0] : failureSummary(furthest.outcome);
    onProgress({
      type: "chunk-unchecked",
      message:
        (stopped === undefined
          ? `This chunk still fails its checks after ${rounds === 1 ? "one attempt" : `${rounds} attempts`}, so `
          : `${stopped}\nSo `) +
        "LarkCode is showing the attempt that got furthest instead of stopping. " +
        (stopped === undefined ? `${error}. ` : "") +
        "Ask in the chat to fix it (it can read the error and the project), or reject the chunk and say what's wrong.",
    });
    return { sha: furthest.sha, output: furthest.output, isFailing: true };
  }
  throw new LarkCodeError(stopped ?? context.failure(failures));
}

/** An attempt that failed its checks, kept in case none passes. */
interface FailedAttempt {
  sha: string;
  output: ChunkCodeOutput;
  outcome: CheckOutcome;
  /** The first problem, for an attempt whose checks passed but that was sent back for another reason. */
  issue?: string;
}

/** How far an attempt's checks got: past setup, past the build, or all the way. */
function progressOf(outcome: CheckOutcome): number {
  return outcome.ok ? 3 : ["setup", "build", "test"].indexOf(outcome.step);
}

/** The attempt that got further, the later one on a tie (it has had more fixes). */
function furthestOf(best: FailedAttempt | undefined, attempt: FailedAttempt): FailedAttempt {
  return best === undefined || progressOf(attempt.outcome) >= progressOf(best.outcome) ? attempt : best;
}

type FailedCheck = Extract<CheckOutcome, { ok: false }>;

/** The version a changed manifest asks for the crashed package, if any does. */
function requirementFor(
  changed: readonly { path: string; after: string }[],
  crash: DependencyCrash,
): string | undefined {
  const python = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");
  for (const file of changed) {
    const requirements = manifestRequirements(file.path, file.after);
    const spec = requirements?.get(crash.name) ?? requirements?.get(python(crash.name));
    if (spec) return spec;
  }
  return undefined;
}

/**
 * What the chunker is told when fixing an attempt: find the cause first, as a person reading the error would, then fix
 * it where it lies. A fix round that only said "return corrected files" rewrote working code around a crash inside a
 * package, three times over.
 */
export const RETURN_FIXED_FILES =
  "Before you change anything, work out the cause from the error and write it in `diagnosis` (one or two " +
  "sentences). Is it in this chunk's code, in a package or its version (an error raised inside a dependency, an API " +
  "that changed between versions), in a tool's configuration, or in the environment (a missing program, the " +
  "network, a download that fails now and then)? Read any project file you need first. Then fix it where it lies: " +
  "the code; the version in the dependency manifest; the config file; or, for the environment, change the project " +
  "so it no longer depends on it (for example, stop downloading something at build time). Don't rewrite working " +
  "code to dodge an error that comes from somewhere else.\n" +
  "Return corrected files. A file you leave out stays as it was in your previous answer, so send only the ones you " +
  "change, and copy any edit's `find` text from the file as your previous answer left it.";

/** What the chunker is told when the project's setup command failed before its chunk as well. */
function setupFixRequest(failed: FailedCheck): string {
  return (
    `The project's setup command fails on the project as it is, before this chunk too, so nothing could be built or ` +
    `tested. ${describeFailure(failed)}\nFix it in this chunk with the smallest change to the project's dependency ` +
    "manifest (whichever this project uses: package.json, pyproject.toml, requirements.txt, go.mod, Cargo.toml, " +
    "Gemfile, ...): for a version conflict, pick versions of the conflicting packages that work together, " +
    "keeping the versions the user chose where you can. Keep the rest of the chunk as it was."
  );
}

/** Says that a check already failed the same way before the chunk; nothing when `failed` is undefined. */
export function reportPreExisting(failed: FailedCheck | undefined, onProgress: (event: ChunkCodeEvent) => void): void {
  if (failed === undefined) return;
  const what = failed.step === "test" ? "The tests" : failed.step === "build" ? "The build" : "Setup";
  onProgress({
    type: "chunk-preexisting-failure",
    message:
      `${what} already failed the same way before this chunk, so LarkCode didn't count it against the chunk. ` +
      `${failureSummary(failed)}`,
  });
}

function reportOversize(oversize: readonly OversizeChunk[], onProgress: (event: ChunkCodeEvent) => void): void {
  if (oversize.length === 0) return;
  onProgress({ type: "chunk-oversize", chunks: [...oversize], message: oversizeWarning(oversize) });
}

/** The package names in `undeclaredPackageIssues` messages (`… imports "name", but …`). */
function undeclaredNames(issues: readonly string[]): string[] {
  return issues.map((issue) => /imports "([^"]+)"/.exec(issue)?.[1]).filter((name) => name !== undefined);
}

/** The note for an attempt that goes back to the chunker: what was wrong with it, in a sentence. */
export function retryNote(
  round: number,
  found: {
    undeclared: readonly string[];
    unused: readonly UnusedSupport[];
    unwired: readonly string[];
    outcome: CheckOutcome;
    preExisting: FailedCheck | undefined;
  },
): string {
  const { undeclared, unused, unwired, outcome, preExisting } = found;
  const problems: string[] = [];
  if (undeclared.length > 0)
    problems.push(
      `it uses ${quotedList(undeclared)} without adding ${undeclared.length === 1 ? "it" : "them"} to the dependencies`,
    );
  if (!outcome.ok && preExisting === undefined) problems.push(`${smokeProblem(outcome)} (${failureSummary(outcome)})`);
  else if (problems.length === 0) {
    if (unused.length > 0)
      problems.push(
        `it adds ${quotedList(unused.map((u) => u.name))} before anything uses ${unused.length === 1 ? "it" : "them"}`,
      );
    if (unwired.length > 0)
      problems.push(
        `nothing in the program uses ${quotedList(unwired)} yet, so you couldn't try ${unwired.length === 1 ? "it" : "them"}`,
      );
  }
  return `Attempt ${round} at this chunk isn't right yet: ${problems.join(", and ")}. I'm sending it back to the chunker with the details.`;
}

function quotedList(names: readonly string[]): string {
  const quoted = names.map((name) => `\`${name}\``);
  return quoted.length <= 1 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
}
