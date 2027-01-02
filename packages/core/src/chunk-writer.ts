import { t } from "@larkcode/i18n";
import { estimateTokens, type ModelProvider } from "@larkcode/providers";
import {
  type AnswerKey,
  type Chunk,
  type ChunkSource,
  type Config,
  chunkSettings,
  designReviewOn,
  isJustInTime,
  type Plan,
  type PlanChunk,
  type Role,
} from "@larkcode/schema";
import { narrate } from "./activity.js";
import {
  type RejectedApproach,
  repeatsRejected,
  type WriteAlternativeContext,
  writeAlternative,
  writeReviewedFix,
} from "./alternative.js";
import { logCheckRun, logTrial } from "./call-log.js";
import { changedFiles } from "./changed-files.js";
import { apiKeyEnvNames, CheckWorktree, scrubEnv } from "./checks.js";
import { type ChunkCodeEvent, type ChunkFileState, rewriteChunk } from "./chunk-code.js";
import { checkpointWithout, chunkBeingFixed } from "./chunk-files.js";
import { isFixing } from "./chunk-fix.js";
import { generateChunk } from "./chunk-generate.js";
import { canLoop } from "./chunk-loop.js";
import { chunkCheckpointLabel, nextDeliveredChunk, PROJECT_PATHSPEC } from "./chunk-state.js";
import { registryLookup } from "./dependency-versions.js";
import { mocksOf, splitDesignCode } from "./design-code.js";
import { loadReferenceImages } from "./design-references.js";
import { type DesignReviewContext, MAX_REVIEW_REFERENCES } from "./design-review.js";
import { LarkCodeError } from "./errors.js";
import type { ExplainedFile } from "./explain.js";
import { type ExplanationToCorrect, explanationToCorrect } from "./explain-fix.js";
import { explainWithParts } from "./explain-parts.js";
import { describeFiles, fileSummariesBefore } from "./file-summaries.js";
import { type FixReviewer, fixReviewer, type ReviewedFix } from "./fix-review.js";
import { isLockfile } from "./generated-files.js";
import { type Checkpoint, GitHelper } from "./git.js";
import { dropKeptAfter, keptChunksAfter, takeKeptChunk } from "./kept-chunks.js";
import { aboutLanguages, chunkLanguages } from "./language-guides.js";
import { withInstallStep, withLockfiles } from "./lockfiles.js";
import type { PageRenderer } from "./page-audit.js";
import type { SessionOptions } from "./phases.js";
import { drawsPictures, pictureFixReviewer } from "./picture-review.js";
import { commitExplorer, commitSource, snapshotExplorer } from "./project-tools.js";
import type { RequestFocus } from "./relevant-files.js";
import type { ReviewLimits } from "./review-limit.js";
import { withCorrections } from "./review-outcome.js";
import { renderSnapshot, snapshotAt } from "./snapshot.js";
import { LEAN_PROJECT_TOKENS, snapshotFor } from "./snapshot-fit.js";
import { HARNESS_FILES, type HarnessStore } from "./store.js";
import { specHasDesignDirection, uiKindOfFiles } from "./ui-skills.js";

/** Progress reported while a chunk is prepared, for a client to show. */
export type DeliveryEvent =
  | { type: "chunk-preparing"; chunk: PlanChunk; position: number; total: number; source: ChunkSource }
  | ChunkCodeEvent
  | { type: "chunk-explaining" }
  | { type: "chunk-skipped"; chunk: PlanChunk };

/** The models and environment writing a chunk needs. */
export interface ChunkWriterOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with. Anything that looks like a credential is removed first. */
  env: Readonly<Record<string, string | undefined>>;
  onProgress?: (event: DeliveryEvent) => void;
  /**
   * Opens and screenshots a chunk's web UI for the design review (the desktop app passes one in). Without one, the
   * review of a UI chunk only checks its code.
   */
  renderPage?: PageRenderer;
  /** How long a finished chunk's reviews may hold it back. Default `REVIEW_LIMITS`. */
  reviewLimits?: ReviewLimits;
}

/** Everything `writeChunk` needs about the session. */
export interface WriteChunkContext {
  root: string;
  store: HarnessStore;
  git: GitHelper;
  plan: Plan;
  index: number;
  options: ChunkWriterOptions;
  now: () => Date;
}

/** A chunk `writeChunk` wrote, with its plan entry as the chunk was written. */
export interface WrittenChunk {
  chunk: Chunk;
  planChunk: PlanChunk;
  /** True when the chunk is one the user approved before going back past it, unchanged since: it stays approved. */
  isApproved: boolean;
}

/**
 * Writes and explains chunk `index`, with the plan entry as it now reads; undefined when the project already has all
 * of its code. `how` is "planned" for the chunk as planned (the chunk the user saw before going back past it, or one
 * prefetched, when nothing before it has changed; otherwise written just in time against the project, in a
 * just-in-time plan; from the answer key, or rewritten to fit the user's changes, otherwise;
 * a different approach instead when that would repeat a rejected one), or "alternative" right after a rejection.
 */
export async function writeChunk(
  context: WriteChunkContext,
  how: "planned" | "alternative",
): Promise<WrittenChunk | undefined> {
  const { store, git, plan, index, options, now } = context;
  const onProgress = options.onProgress ?? (() => {});
  const plannedChunk = plan.chunks[index];
  if (!plannedChunk) throw new Error(`writeChunk: no chunk at index ${index}`);
  const [answerKey, config, spec] = await Promise.all([
    store.readAnswerKey(),
    store.readConfig(),
    store.readText(HARNESS_FILES.spec),
  ]);
  const stage = isJustInTime(answerKey) ? undefined : stageShas(answerKey, plan, index);

  const project = await git.checkpoint(
    `${chunkCheckpointLabel(plannedChunk.id)}-base`,
    `LarkCode: before chunk ${plannedChunk.id}`,
  );
  // A chunk being fixed is still in the user's files, but the fixed version replaces it rather than adding to it.
  const shown = how === "alternative" ? await chunkBeingFixed(git, plannedChunk) : undefined;
  const base = shown ? await checkpointWithout(git, project, shown) : project;
  await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...base, chunkId: plannedChunk.id });
  const preparing = (source: ChunkSource) =>
    onProgress({
      type: "chunk-preparing",
      chunk: plannedChunk,
      position: index + 1,
      total: plan.chunks.length,
      source,
    });

  let source: ChunkSource = "alternative";
  let planChunk = plannedChunk;
  let appliedSha: string | undefined;
  /** The chunk as its writer left it, when it got its lockfiles after that. */
  let writtenSha: string | undefined;
  let prefetched: Chunk | undefined;
  let isApproved = false;
  const explaining = explainingAhead({ ...context, config, spec, baseSha: base.sha });
  if (how === "planned") {
    let sha: string;
    const kept = await takeKeptChunk(store, git, { baseSha: base.sha, plan, chunkId: planChunk.id });
    if (kept !== undefined) {
      ({ chunk: prefetched, isApproved } = kept);
      source = prefetched.source;
      preparing(source);
      narrate(
        isApproved
          ? t`You approved this chunk before going back, and nothing before it has changed, so here it is as you left it.`
          : t`I'd already written and checked this chunk, and nothing before it has changed, so it's ready now.`,
      );
      sha = prefetched.appliedSha;
    } else {
      // Written afresh, so the chunks kept after it were written on other code, and their approvals no longer stand.
      if (!(await isMovable(store, plan, index))) await dropKeptAfter(store, git, plan, index);
      if (stage === undefined) {
        source = "generated";
        preparing(source);
        const onChecked = (checkedSha: string) => explaining.start(checkedSha, plannedChunk);
        try {
          ({ sha, writtenSha } = await generateForPlan({
            ...context,
            config,
            spec,
            baseSha: base.sha,
            planChunk,
            onChecked,
            onProgress,
          }));
        } catch (err) {
          explaining.stop();
          throw err;
        }
      } else {
        const isOnPlan = !(await git.hasChanges(stage.expectedSha, base.sha, PROJECT_PATHSPEC));
        source = isOnPlan ? "answer-key" : "regenerated";
        preparing(source);
        sha = isOnPlan
          ? await commitStageFiles(git, { base, ...stage, chunk: planChunk })
          : await rewriteForUserChanges({ ...context, config, spec, base, ...stage, planChunk, onProgress });
      }
    }
    if (!(await git.hasChanges(base.sha, sha, PROJECT_PATHSPEC))) {
      explaining.stop();
      return undefined;
    }
    // After a rejection and a step back, the planned code may be the very approach the user turned down.
    if (!(await repeatsRejected(git, sha, planChunk.attempts, planChunk.files))) appliedSha = sha;
    else {
      narrate(t`The planned code for this chunk is the approach you turned down, so I'm writing a different one.`);
      explaining.stop();
      writtenSha = undefined;
      source = "alternative";
      prefetched = undefined;
      isApproved = false;
    }
  }
  if (appliedSha === undefined) {
    if (how === "alternative") preparing(source);
    // The next chunk, written ahead, can often be moved onto a fix (see `movedOntoFix`), but not onto another approach.
    if (!(await isMovable(store, plan, index))) await dropKeptAfter(store, git, plan, index);
    ({ appliedSha, planChunk } = await alternativeForChunk({
      ...context,
      config,
      spec,
      base,
      stageSha: stage?.stageSha,
      planChunk,
      onProgress,
    }));
  }

  const files = await changedFiles(git, base.sha, appliedSha);
  // A lockfile says nothing to explain, so it doesn't make an explanation written ahead out of date either.
  const explained = explaining.take(writtenSha ?? appliedSha);
  const changes = files.map((f) => ({ file: f.path, patch: f.patch }));
  planChunk = await planChunkAsWritten(git, planChunk, { baseSha: base.sha, sha: appliedSha, files });
  const verify = await withInstallStep(git, planChunk.verify, {
    baseSha: base.sha,
    sha: appliedSha,
    paths: files.map((file) => file.path),
    setup: config.checks?.setup,
  });
  if (prefetched !== undefined) {
    return { chunk: { ...prefetched, baseSha: base.sha, appliedSha, source, changes, verify }, planChunk, isApproved };
  }
  onProgress({ type: "chunk-explaining" });
  const correcting =
    explained === undefined
      ? ((await explaining.toCorrect({ sha: writtenSha ?? appliedSha, files })) ??
        (await explanationBeforeFix(context, plannedChunk, { sha: appliedSha, files })))
      : undefined;
  const explanation = await (explained ?? explainChunk({ ...context, spec, config, planChunk, files, correcting }));
  return {
    chunk: {
      id: planChunk.id,
      baseSha: base.sha,
      appliedSha,
      source,
      changes,
      ...explanation,
      verify,
    },
    planChunk,
    isApproved: false,
  };
}

/** The explanation the user saw before they had `planChunk` fixed, to correct; undefined when it isn't a fix. */
async function explanationBeforeFix(
  { store, git }: WriteChunkContext,
  planChunk: PlanChunk,
  fixed: { sha: string; files: ExplainedFile[] },
): Promise<ExplanationToCorrect | undefined> {
  if (!isFixing(planChunk)) return undefined;
  const shown = await store.tryReadChunk(planChunk.id);
  if (shown === undefined || shown.appliedSha !== planChunk.attempts.at(-1)?.sha) return undefined;
  return explanationToCorrect(git, shown, { ...fixed, files: withoutLockfiles(fixed.files) });
}

async function conventionsFor(store: HarnessStore, plan: Plan, index: number): Promise<string> {
  return withCorrections(await store.readText(HARNESS_FILES.conventions), plan.chunks.slice(0, index));
}

/** A lockfile has nothing to explain, and is longer than the rest of the project. */
function withoutLockfiles(files: readonly ExplainedFile[]): ExplainedFile[] {
  return files.filter((file) => !isLockfile(file.path));
}

/**
 * Whether the chunk after this one, written ahead, may still be of use: this one is being fixed, or is a fix the user
 * had put before it.
 */
async function isMovable(store: HarnessStore, plan: Plan, index: number): Promise<boolean> {
  const chunk = plan.chunks[index];
  if (chunk === undefined || !(isFixing(chunk) || chunk.addedFix)) return false;
  // Any the user had approved are kept from when they went back, and have to be approved again.
  return (await keptChunksAfter(store, plan, index)).every((kept) => !kept.isApproved);
}

/** `planChunk` with the files its commit changed, for a small change or an added fix, which only guessed them before. */
async function planChunkAsWritten(
  git: GitHelper,
  planChunk: PlanChunk,
  { baseSha, sha, files }: { baseSha: string; sha: string; files: readonly ExplainedFile[] },
): Promise<PlanChunk> {
  if (!planChunk.wholeRequest && !planChunk.addedFix) return planChunk;
  const { total } = await git.chunkLines(baseSha, sha);
  return { ...planChunk, files: files.map((file) => file.path), estLines: total };
}

/**
 * Explains a version of the chunk while its reviews still run, so the user doesn't wait for one after the other. When
 * the reviews change the chunk, what was said about it is corrected.
 */
function explainingAhead(context: WriteChunkContext & { spec: string; config: Config; baseSha: string }) {
  const { git, baseSha, options } = context;
  let ahead: { sha: string; stop: AbortController; explanation: Promise<ChunkExplanation> } | undefined;
  const explain = async (sha: string, planned: PlanChunk, signal: AbortSignal) => {
    const files = await changedFiles(git, baseSha, sha);
    const planChunk = await planChunkAsWritten(git, planned, { baseSha, sha, files });
    return explainChunk({ ...context, options: { ...options, signal }, planChunk, files });
  };
  const stop = () => ahead?.stop.abort();
  return {
    start(sha: string, planned: PlanChunk): void {
      const stopping = new AbortController();
      const signals = [stopping.signal, ...(options.signal ? [options.signal] : [])];
      const explanation = explain(sha, planned, AbortSignal.any(signals));
      // Whoever takes it hears of a failure; when nobody does, it doesn't matter.
      explanation.catch(() => undefined);
      ahead = { sha, stop: stopping, explanation };
    },
    /** The explanation of `sha`, when that is the version it was begun for. */
    take(sha: string): Promise<ChunkExplanation> | undefined {
      return ahead?.sha === sha ? ahead.explanation : undefined;
    },
    /**
     * The explanation of the version before the reviews' fixes, to correct for `fixed`. One still being written is
     * waited for: it began long before a new one would. Undefined when there is none, or little of its code is left.
     */
    async toCorrect(fixed: { sha: string; files: ExplainedFile[] }): Promise<ExplanationToCorrect | undefined> {
      if (ahead === undefined) return undefined;
      const { sha: appliedSha, explanation } = ahead;
      const said = await explanation.catch(() => undefined);
      return (
        said && explanationToCorrect(git, { appliedSha, ...said }, { ...fixed, files: withoutLockfiles(fixed.files) })
      );
    },
    stop,
  };
}

/** What the explainer says about a chunk: everything in `Chunk` that isn't its code or where it came from. */
export type ChunkExplanation = Pick<
  Chunk,
  "summary" | "annotations" | "whyNotes" | "unitTests" | "filePurposes" | "folderPurposes" | "fileSummaries" | "next"
>;

/** Has the explainer annotate a chunk's changed files. */
export async function explainChunk(
  context: Pick<WriteChunkContext, "store" | "plan" | "index" | "options"> & {
    spec: string;
    config: Config;
    planChunk: PlanChunk;
    files: ExplainedFile[];
    correcting?: ExplanationToCorrect;
  },
): Promise<ChunkExplanation> {
  const { store, plan, index, options, spec, config, planChunk, correcting } = context;
  const files = withoutLockfiles(context.files);
  const explainer = options.providerFor("explainer");
  const paths = files.map((f) => f.path);
  const summariesBefore = new Map([
    ...(correcting?.summariesBefore ?? []),
    ...(await fileSummariesBefore(store, plan, index, paths)),
  ]);
  const nextPlanChunk = nextDeliveredChunk(plan, index);
  const explanation = await explainWithParts(
    explainer,
    {
      spec,
      depth: config.depth,
      chunk: planChunk,
      position: { index: index + 1, total: plan.chunks.length },
      files,
      nextChunk: nextPlanChunk,
      summariesBefore,
      correcting,
    },
    options.signal,
  );
  const fileSummaries = await describeFiles(explainer, {
    files,
    before: summariesBefore,
    replies: explanation.fileSummaries,
    signal: options.signal,
  });
  return {
    summary: explanation.summary,
    annotations: explanation.annotations,
    whyNotes: explanation.whyNotes,
    unitTests: explanation.unitTests,
    filePurposes: explanation.filePurposes,
    folderPurposes: explanation.folderPurposes,
    fileSummaries,
    next:
      nextPlanChunk === undefined
        ? null
        : { title: nextPlanChunk.title, ...(explanation.next ?? nextAsPlanned(nextPlanChunk)) },
  };
}

/** What the plan says about the next chunk, when the explainer didn't. */
function nextAsPlanned({ intent }: PlanChunk): Pick<NonNullable<Chunk["next"]>, "summary" | "connectsVia"> {
  return { summary: intent, connectsVia: "It is the next step of the plan." };
}

/** A chunk's commit, and the one its writer left, which differs when LarkCode then updated the lockfiles. */
export interface GeneratedChunk {
  sha: string;
  writtenSha: string;
}

/** Writes a just-in-time chunk on `baseSha` from its plan entry, checked in a temporary worktree. */
export async function generateForPlan(
  context: WriteChunkContext & {
    config: Config;
    spec: string;
    baseSha: string;
    planChunk: PlanChunk;
    /** Hears of a version that passed its checks, before the reviews (see `GenerateChunkContext.onChecked`). */
    onChecked?: (sha: string) => void;
    onProgress: (event: DeliveryEvent) => void;
  },
): Promise<GeneratedChunk> {
  const { store, git, plan, index, options, config, spec, baseSha, planChunk, onChecked, onProgress } = context;
  const [conventions, lld, snapshot, files] = await Promise.all([
    conventionsFor(store, plan, index),
    store.readLld(),
    snapshotAt(git, baseSha),
    Promise.all(planChunk.files.map(async (path) => ({ path, content: await git.tryShowFile(baseSha, path) }))),
  ]);
  const languages = chunkLanguages(planChunk);
  const chunker = aboutLanguages(options.providerFor("chunker"), languages);
  const design = splitDesignCode(spec, planChunk);
  const designTokens = estimateTokens(design.spec + design.designCode + lld);
  const { loop, review, lean } = chunkSettings(config);
  const isLoop = loop && canLoop(chunker);
  const shown = await snapshotFor(snapshot, [chunker], chunkFocus(planChunk, spec), {
    reserved: designTokens,
    // A model that answers in one go pays for the project once, and can't open what is missing as it works.
    isRepeated: isLoop,
    ...(isLoop && lean ? { maxTokens: LEAN_PROJECT_TOKENS } : {}),
  });
  const shownPaths = new Set(shown.files.map((file) => file.path));
  const laterChunks = plan.chunks.slice(index + 1).filter((c) => c.status === "pending" || c.status === "partial");
  const env = scrubEnv(options.env, apiKeyEnvNames(config));
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env,
    signal: options.signal,
    cache: options.checkCache,
    onRun: logCheckRun(store),
    onTrial: logTrial(store),
  });
  try {
    const { baseSha: startSha } = await store.readAnswerKey();
    const designReview = await designReviewFor({ store, config, spec, planChunk, options, worktree, env, startSha });
    const screen = planChunk.wholeRequest
      ? await reviewerOfChange({ git, worktree, baseSha, chunk: planChunk }, { store, config, spec, options })
      : undefined;
    const writtenSha = await generateChunk({
      reviewLimits: options.reviewLimits,
      screen,
      design: designReview && lean ? { ...designReview, depth: "thorough" } : designReview,
      loop,
      start: lean ? "lean" : "full",
      logicReviewer: review ? aboutLanguages(options.providerFor("planner"), languages) : undefined,
      chunker,
      git,
      worktree,
      baseSha,
      input: {
        ...design,
        lld,
        conventions,
        chunk: planChunk,
        position: { index: index + 1, total: plan.chunks.length },
        laterChunks,
        project: renderSnapshot(shown),
        files: files.map((file) => ({ ...file, isInProject: shownPaths.has(file.path) })),
        checks: config.checks,
        budget: config.budget,
      },
      explorer: snapshotExplorer((paths) => commitSource(git, baseSha, paths), shown),
      existingPaths: await git.listFilesAt(baseSha),
      latestVersion: registryLookup({
        cwd: () => git.cwd,
        env: scrubEnv(options.env, apiKeyEnvNames(config)),
        signal: options.signal,
      }),
      onChecked,
      onProgress,
      signal: options.signal,
    });
    return { sha: await withLockfiles(git, worktree, { baseSha, sha: writtenSha }), writtenSha };
  } finally {
    await worktree.dispose();
  }
}

/**
 * What the design review of a chunk needs, or undefined when the chunk isn't reviewed: the review is off and the HLD has
 * no mocks (with mocks, the page is still compared with them, as that calls no model), the chunk doesn't change a web
 * UI, or the task has no design (no design direction or design system in its HLD), as a small change done in one chunk:
 * `reviewerOfChange` looks at that. `needsDesign: false` leaves out that last condition.
 */
export async function designReviewFor(context: {
  store: HarnessStore;
  config: Config;
  spec: string;
  planChunk: PlanChunk;
  options: ChunkWriterOptions;
  worktree: CheckWorktree;
  env: Readonly<Record<string, string>>;
  startSha: string;
  needsDesign?: boolean;
}): Promise<DesignReviewContext | undefined> {
  const { store, config, spec, planChunk, options, worktree, env, startSha, needsDesign = true } = context;
  if (planChunk.wholeRequest && needsDesign) return undefined;
  const isReviewed = designReviewOn(config);
  const isWeb = uiKindOfFiles(planChunk.files) === "web";
  const { preview, pictures } = config.checks ?? {};
  // Any file may change what a program draws, so its pictures tell whether there is something to look at.
  const drawn = isReviewed && (!isWeb || preview === undefined) ? pictures : undefined;
  if (!isWeb && drawn === undefined) return undefined;
  const mocks = mocksOf(spec);
  if (!isReviewed && mocks.length === 0) return undefined;
  const design = await store.readDesign();
  if (needsDesign && design.system === null && !specHasDesignDirection(spec)) return undefined;
  return {
    // It judges pictures, which no language guide helps with.
    reviewer: isReviewed ? aboutLanguages(options.providerFor("planner"), []) : undefined,
    git: new GitHelper(store.projectRoot, { signal: options.signal }),
    mocks,
    startSha,
    renderPage: options.renderPage,
    worktree,
    env,
    spec,
    design,
    referenceImages: await loadReferenceImages(store, design.references, MAX_REVIEW_REFERENCES),
    preview,
    pictures: drawn,
    signal: options.signal,
  };
}

/** The answer-key commits before and after chunk `index`. */
function stageShas(answerKey: AnswerKey, plan: Plan, index: number): { expectedSha: string; stageSha: string } {
  const stage = answerKey.stages[index];
  const previous = index === 0 ? answerKey.baseSha : answerKey.stages[index - 1]?.sha;
  if (answerKey.stages.length !== plan.chunks.length || !stage || previous === undefined) {
    throw new LarkCodeError(
      t`answer-key.json and plan.json don't match (one stage per chunk is expected). Run "larkcode back" to the plan, then "larkcode plan --feedback <changes>" to rewrite it.`,
    );
  }
  return { expectedSha: previous, stageSha: stage.sha };
}

/** What a chunk is about: its files and its items; the brief too when the chunk is the whole request. */
function chunkFocus(chunk: PlanChunk, spec: string): RequestFocus {
  const items = chunk.items ?? [];
  return {
    text: [
      chunk.title,
      chunk.intent,
      ...items.map((item) => `${item.name} ${item.file}: ${item.detail} ${item.usedBy ?? ""}`),
      ...(chunk.wholeRequest ? [spec] : []),
    ].join("\n"),
    files: [...chunk.files, ...items.map((item) => item.file)],
  };
}

/**
 * The chunk as planned: its files from the answer key's stage, written over the base snapshot. The files are the plan
 * entry's plus every file the stage changes, so an entry an alternative rewrote (after a rejection and a step back)
 * still gets the planned code, which `writeChunk` then recognises as the rejected approach.
 */
async function commitStageFiles(
  git: GitHelper,
  shas: { base: Checkpoint; expectedSha: string; stageSha: string; chunk: PlanChunk },
): Promise<string> {
  const { base, expectedSha, stageSha, chunk } = shas;
  const staged = await git.changedFiles(expectedSha, stageSha, PROJECT_PATHSPEC);
  const files = await Promise.all(
    [...new Set([...chunk.files, ...staged])].map(async (path) => {
      const content = await git.tryShowFile(stageSha, path);
      return content === undefined ? [] : [{ path, content }];
    }),
  );
  return git.commitFiles({ base: base.sha, files: files.flat(), message: `LarkCode: chunk ${chunk.id}` });
}

async function rewriteForUserChanges(
  context: WriteChunkContext & {
    config: Config;
    spec: string;
    base: Checkpoint;
    expectedSha: string;
    stageSha: string;
    planChunk: PlanChunk;
    onProgress: (event: DeliveryEvent) => void;
  },
): Promise<string> {
  const { store, git, plan, index, options, config, spec, base, expectedSha, stageSha, planChunk, onProgress } =
    context;
  const [conventions, departures, files] = await Promise.all([
    conventionsFor(store, plan, index),
    git.diff(expectedSha, base.sha, PROJECT_PATHSPEC),
    Promise.all(
      planChunk.files.map(
        async (path): Promise<ChunkFileState> => ({
          path,
          current: await git.tryShowFile(base.sha, path),
          planned: await git.tryShowFile(stageSha, path),
        }),
      ),
    ),
  ]);
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
    cache: options.checkCache,
    onRun: logCheckRun(store),
    onTrial: logTrial(store),
  });
  try {
    return await rewriteChunk({
      loop: chunkSettings(config).loop,
      chunker: aboutLanguages(options.providerFor("chunker"), chunkLanguages(planChunk)),
      git,
      worktree,
      baseSha: base.sha,
      input: {
        ...splitDesignCode(spec, planChunk),
        conventions,
        chunk: planChunk,
        files,
        departures,
        budget: config.budget,
      },
      latestVersion: registryLookup({
        cwd: () => git.cwd,
        env: scrubEnv(options.env, apiKeyEnvNames(config)),
        signal: options.signal,
      }),
      onProgress,
      signal: options.signal,
    });
  } finally {
    await worktree.dispose();
  }
}

/** Has the chunker write a different approach to a chunk the user rejected, build-checked on the base snapshot. */
async function alternativeForChunk(
  context: WriteChunkContext & {
    config: Config;
    spec: string;
    base: Checkpoint;
    /** The answer key's stage for the chunk; undefined in a just-in-time plan, which has no planned code. */
    stageSha: string | undefined;
    planChunk: PlanChunk;
    onProgress: (event: DeliveryEvent) => void;
  },
): Promise<{ appliedSha: string; planChunk: PlanChunk }> {
  const { store, git, plan, index, options, config, spec, base, stageSha, planChunk, onProgress } = context;
  const [conventions, rejected, files] = await Promise.all([
    conventionsFor(store, plan, index),
    Promise.all(
      planChunk.attempts.map(
        async (attempt): Promise<RejectedApproach> => ({
          attempt,
          patch:
            attempt.sha === undefined ? undefined : await git.diff(`${attempt.sha}^`, attempt.sha, PROJECT_PATHSPEC),
        }),
      ),
    ),
    Promise.all(
      planChunk.files.map(
        async (path): Promise<ChunkFileState> => ({
          path,
          current: await git.tryShowFile(base.sha, path),
          planned: stageSha === undefined ? undefined : await git.tryShowFile(stageSha, path),
        }),
      ),
    ),
  ]);
  const laterChunks = plan.chunks.slice(index + 1).filter((c) => c.status === "pending" || c.status === "partial");
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
    cache: options.checkCache,
    onRun: logCheckRun(store),
    onTrial: logTrial(store),
  });
  try {
    const context: WriteAlternativeContext = {
      reviewLimits: options.reviewLimits,
      loop: chunkSettings(config).loop,
      chunker: aboutLanguages(options.providerFor("chunker"), chunkLanguages(planChunk)),
      git,
      worktree,
      baseSha: base.sha,
      input: {
        ...splitDesignCode(spec, planChunk),
        conventions,
        chunk: planChunk,
        rejected,
        files,
        laterChunks,
        budget: config.budget,
      },
      explorer: await commitExplorer(git, base.sha),
      latestVersion: registryLookup({
        cwd: () => git.cwd,
        env: scrubEnv(options.env, apiKeyEnvNames(config)),
        signal: options.signal,
      }),
      onProgress,
      signal: options.signal,
    };
    const review = await reviewerOfFix(context, { store, config, spec, options });
    const written = review ? await writeReviewedFix(context, review) : await writeAlternative(context);
    const appliedSha = await withLockfiles(git, worktree, { baseSha: base.sha, sha: written.appliedSha });
    return { ...written, appliedSha };
  } finally {
    await worktree.dispose();
  }
}

/** What looks at the screen after a fix the user asked for; undefined for work whose design isn't reviewed. */
async function reviewerOfFix(
  { git, worktree, baseSha, input }: WriteAlternativeContext,
  { store, config, spec, options }: ScreenSettings,
): Promise<FixReviewer | undefined> {
  const { chunk } = input;
  const sentBack = chunk.attempts.at(-1);
  if (!isFixing(chunk) || sentBack?.sha === undefined || sentBack.reason === undefined) return undefined;
  const reviewed = { request: sentBack.reason, chunk, shownSha: sentBack.sha };
  return screenReviewer({ git, worktree, baseSha }, reviewed, { store, config, spec, options });
}

/** What looks at the screen before and after a small change done in one chunk; undefined for one no screen shows. */
function reviewerOfChange(
  { git, worktree, baseSha, chunk }: { git: GitHelper; worktree: CheckWorktree; baseSha: string; chunk: PlanChunk },
  settings: ScreenSettings,
): Promise<FixReviewer | undefined> {
  const reviewed = { request: settings.spec, chunk, shownSha: baseSha, isChange: true };
  return screenReviewer({ git, worktree, baseSha }, reviewed, settings);
}

type ScreenSettings = Pick<WriteChunkContext, "store" | "options"> & { config: Config; spec: string };

async function screenReviewer(
  { git, worktree, baseSha }: { git: GitHelper; worktree: CheckWorktree; baseSha: string },
  reviewed: ReviewedFix,
  { store, config, spec, options }: ScreenSettings,
): Promise<FixReviewer | undefined> {
  const { chunk, shownSha, isChange } = reviewed;
  const env = scrubEnv(options.env, apiKeyEnvNames(config));
  const design = await designReviewFor({
    ...{ store, config, spec, options, worktree, env, startSha: baseSha, needsDesign: !isChange },
    // The work may lie in any file of the project, so what decides is whether that project has a web UI.
    planChunk: { ...chunk, files: [...chunk.files, ...(await git.listFilesAt(shownSha))] },
  });
  if (design && drawsPictures(design)) return pictureFixReviewer(design, reviewed);
  const { reviewer, renderPage } = design ?? {};
  if (!design || !reviewer || !renderPage) return undefined;
  return fixReviewer({ ...design, reviewer, renderPage }, reviewed);
}
