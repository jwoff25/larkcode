import { resolve } from "node:path";
import { type Language, t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import {
  ANSWER_KEY_REF,
  ANSWER_KEY_STAGE_REF_PREFIX,
  type AnswerKey,
  type Budget,
  type Cursor,
  justInTimeAnswerKey,
  type Plan,
  type PlanChunk,
  type Role,
} from "@larkcode/schema";
import { narrate } from "./activity.js";
import { type AnswerKeyEvent, writeAnswerKey } from "./answer-key.js";
import { forgetAdditions } from "./big-requests.js";
import { logCheckRun } from "./call-log.js";
import { apiKeyEnvNames, CheckWorktree, scrubEnv } from "./checks.js";
import { registryLookup } from "./dependency-versions.js";
import { conversationLanguage } from "./document-language.js";
import { type EntryPoint, findEntryPoints, missingEntryPoints } from "./entry-points.js";
import { LarkCodeError } from "./errors.js";
import { type FileContent, GitHelper } from "./git.js";
import { type OutlineEvent, type OutlinePromptInput, outlineBehind, renderLld, writeOutline } from "./outline-plan.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { commitSource, type ProjectExplorer, snapshotExplorer } from "./project-tools.js";
import { requeueAddedFixes } from "./queued-fixes.js";
import { assertNotReadOnly } from "./read-only.js";
import { type ProjectSnapshot, renderSnapshot, snapshotAt } from "./snapshot.js";
import { snapshotFor } from "./snapshot-fit.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { type PlanEvent, writePlan } from "./write-plan.js";

/** Progress reported by `planSession`, for a client to show. */
export type PlanningEvent =
  | AnswerKeyEvent
  | PlanEvent
  | OutlineEvent
  | { type: "answer-key-passed"; answerKey: AnswerKey };

/** Options for `planSession`. */
export interface PlanSessionOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with. Anything that looks like a credential is removed first. */
  env: Readonly<Record<string, string | undefined>>;
  /** Required at PLAN_REVIEW: what the user wants changed in the plan. */
  feedback?: string;
  /**
   * With `feedback` at PLAN_REVIEW: write a brand-new plan from the spec, with `feedback` as the user's instructions,
   * instead of revising the current plan (the chunker never sees it). For starting over.
   */
  fresh?: boolean;
  onProgress?: (event: PlanningEvent) => void;
  /** True for a request from the chat split by feature: the chunker writes one chunk for each. */
  quick?: boolean;
}

/** What `planSession` produced. */
export interface PlanSessionResult {
  plan: Plan;
  answerKey: AnswerKey;
}

/**
 * Writes the plan and moves to PLAN_REVIEW; at PLAN_REVIEW, rewrites it from `feedback`. By default (config
 * `chunking` absent or `just-in-time`) the chunker outlines the plan in one call, item by item and with no code; each
 * chunk's code is written when the user reaches it. With `chunking: "answer-key"` it runs the hidden ANSWER_KEY phase
 * (if it hasn't run yet) and cuts the answer key into build-checked stages, keeping the answer key on feedback. Check
 * commands run in a temporary worktree; the user's working tree, HEAD and index are never touched.
 * @throws LarkCodeError at the wrong phase, when a model fails, or when checks still fail after the last attempt.
 */
export async function planSession(projectRoot: string, options: PlanSessionOptions): Promise<PlanSessionResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`write the plan`);
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const onProgress = options.onProgress ?? (() => {});
  const store = new HarnessStore(root);
  let cursor = await store.readCursor();
  requirePhase(cursor, ["ANSWER_KEY", "PLAN", "PLAN_REVIEW"], t`write a plan`);
  if (cursor.phase === "PLAN_REVIEW" && options.feedback === undefined) {
    throw new LarkCodeError(t`The plan is already written. Pass --feedback to change it, or run "larkcode approve".`);
  }
  if (cursor.phase !== "PLAN_REVIEW" && options.feedback !== undefined) {
    throw new LarkCodeError(t`There is no plan to give feedback on yet. Run "larkcode plan" without --feedback first.`);
  }
  const baseSha = cursor.approvedSha;
  if (baseSha === null) throw new LarkCodeError(t`The spec has no approved checkpoint. Run "larkcode approve" first.`);

  // A new plan replaces the old one's chunks, but not the fixes the user added to it: they join the new one.
  await requeueAddedFixes(store);
  // A big request that hasn't joined the old plan yet is drafted again for the new one.
  await forgetAdditions(store);
  const git = new GitHelper(root, { signal: options.signal });
  const [config, spec] = await Promise.all([store.readConfig(), store.readText(HARNESS_FILES.spec)]);
  const snapshot = await snapshotAt(git, baseSha);
  const planners = config.chunking === "answer-key" ? (["planner", "chunker"] as const) : (["chunker"] as const);
  const shown = await snapshotFor(snapshot, planners.map(options.providerFor), {
    text: options.feedback === undefined ? spec : `${options.feedback}\n${spec}`,
  });
  const project = renderSnapshot(shown);
  // One explorer for the whole step: the chunker sees what the planner looked at for the answer key.
  const explorer = snapshotExplorer((paths) => commitSource(git, baseSha, paths), shown);
  if (config.chunking !== "answer-key") {
    return outlineSession(store, cursor, {
      ...options,
      git,
      baseSha,
      spec,
      project,
      snapshot,
      explorer,
      budget: config.budget,
      language: conversationLanguage(config),
      now,
    });
  }
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
    cache: options.checkCache,
    onRun: logCheckRun(store),
  });

  try {
    let answerKey: AnswerKey;
    let answerKeyFiles: FileContent[];
    if (cursor.phase === "ANSWER_KEY") {
      const written = await writeAnswerKey({
        planner: options.providerFor("planner"),
        git,
        worktree,
        baseSha,
        input: { spec, project, checks: config.checks },
        explorer,
        latestVersion: registryLookup({
          cwd: () => git.cwd,
          env: scrubEnv(options.env, apiKeyEnvNames(config)),
          signal: options.signal,
        }),
        onProgress,
        signal: options.signal,
      });
      answerKeyFiles = written.files;
      answerKey = {
        baseSha,
        sha: written.sha,
        files: written.files.map((f) => f.path),
        checks: written.checks,
        stages: [],
      };
      await git.updateRef(ANSWER_KEY_REF, answerKey.sha);
      await store.writeAnswerKey(answerKey);
      onProgress({ type: "answer-key-passed", answerKey });
      cursor = await moveTo(store, cursor, "PLAN", { now });
    } else {
      answerKey = await store.readAnswerKey();
      answerKeyFiles = await Promise.all(
        answerKey.files.map(async (path) => ({ path, content: await git.showFile(answerKey.sha, path) })),
      );
    }

    const revising = cursor.phase === "PLAN_REVIEW" && options.feedback !== undefined;
    const revision =
      revising && !options.fresh ? { plan: await store.readPlan(), feedback: options.feedback ?? "" } : undefined;
    const guidance = revising && options.fresh ? options.feedback : undefined;
    const checked = await writePlan({
      chunker: options.providerFor("chunker"),
      git,
      worktree,
      baseSha,
      hasPassingTests: answerKey.checks.test !== "failed",
      input: {
        spec,
        project,
        answerKey: answerKeyFiles,
        budget: config.budget,
        revision,
        guidance,
        quick: options.quick,
        entryPoints: entryPointsToBuild(snapshot, answerKeyFiles),
      },
      explorer,
      onProgress,
      signal: options.signal,
    });

    const plan: Plan = { chunks: checked.chunks };
    narrate(planNote(checked.chunks));
    answerKey = { ...answerKey, stages: checked.stages };
    await git.deleteRefs(ANSWER_KEY_STAGE_REF_PREFIX);
    for (const stage of checked.stages)
      await git.updateRef(`${ANSWER_KEY_STAGE_REF_PREFIX}${stage.chunkId}`, stage.sha);
    await Promise.all([store.writePlan(plan), store.writeAnswerKey(answerKey)]);
    if (cursor.phase === "PLAN") await moveTo(store, cursor, "PLAN_REVIEW", { now });
    return { plan, answerKey };
  } finally {
    await worktree.dispose();
  }
}

/**
 * The just-in-time plan: drops any answer key (its refs too), records a just-in-time one that only names the base, has
 * the chunker outline the chunks, and moves to PLAN_REVIEW.
 */
async function outlineSession(
  store: HarnessStore,
  cursor: Cursor,
  context: PlanSessionOptions & {
    git: GitHelper;
    baseSha: string;
    spec: string;
    project: string;
    snapshot: ProjectSnapshot;
    explorer: ProjectExplorer;
    budget: Budget;
    language: Language;
    now: () => Date;
  },
): Promise<PlanSessionResult> {
  const { git, baseSha, spec, project, snapshot, explorer, budget, language, now, feedback, fresh, quick, signal } =
    context;
  const revising = cursor.phase === "PLAN_REVIEW" && feedback !== undefined;
  const drafts = await store.readDesignDrafts();
  const revision = revising && !fresh ? await currentOutline(store, drafts.lld, specTitle(spec), feedback) : undefined;
  const guidance = revising && fresh ? feedback : undefined;
  narrate(
    revising
      ? t`Revising the LLD and the chunks with your feedback.`
      : t`Writing the LLD now: how the code will be laid out, then the chunks it will arrive in.`,
  );
  const { design, chunks } = await writeOutline({
    chunker: context.providerFor("chunker"),
    input: {
      spec,
      project,
      budget,
      revision,
      guidance,
      quick,
      entryPoints: missingEntryPoints(findEntryPoints(snapshotFiles(snapshot)), snapshot.paths),
    },
    existingPaths: snapshot.paths,
    explorer,
    onProgress: context.onProgress ?? (() => {}),
    signal,
  });
  const plan: Plan = { chunks };
  narrate(planNote(chunks));
  const answerKey = justInTimeAnswerKey(baseSha);
  await git.deleteRefs(ANSWER_KEY_STAGE_REF_PREFIX);
  await git.deleteRefs(ANSWER_KEY_REF);
  await Promise.all([
    store.writePlan(plan),
    store.writeAnswerKey(answerKey),
    store.writeText(HARNESS_FILES.lld, renderLld(design, specTitle(spec), language)),
    store.writeDesignDrafts({ ...drafts, lld: design }),
  ]);
  if (cursor.phase === "PLAN_REVIEW") return { plan, answerKey };
  // A just-in-time plan has no answer key to write: ANSWER_KEY passes straight through PLAN.
  const atPlan = cursor.phase === "ANSWER_KEY" ? await moveTo(store, cursor, "PLAN", { now }) : cursor;
  await moveTo(store, atPlan, "PLAN_REVIEW", { now });
  return { plan, answerKey };
}

/** The LLD and chunks the user gave `feedback` on, with the outline behind them when they are as it left them. */
async function currentOutline(
  store: HarnessStore,
  design: unknown,
  title: string,
  feedback: string,
): Promise<OutlinePromptInput["revision"]> {
  const [lld, plan] = await Promise.all([store.readLld(), store.readPlan()]);
  const previous = outlineBehind(design, lld, title, plan);
  return { lld, plan, feedback, ...(previous ? { previous } : {}) };
}

/** The HLD's title: its first heading, for the LLD's own. */
function specTitle(spec: string): string {
  return /^# (.+)$/m.exec(spec)?.[1]?.trim() ?? t`Low Level Design`;
}

function snapshotFiles(snapshot: ProjectSnapshot): Map<string, string> {
  return new Map(snapshot.files.map((f) => [f.path, f.content]));
}

/**
 * The entry points that the answer key creates: files the finished project's scripts run that the base doesn't have,
 * such as the `src/server.ts` a boilerplate package.json's dev script names.
 */
export function entryPointsToBuild(snapshot: ProjectSnapshot, answerKey: readonly FileContent[]): EntryPoint[] {
  const finished = new Map(snapshot.files.map((f) => [f.path, f.content]));
  for (const file of answerKey) finished.set(file.path, file.content);
  const delivered = new Set(answerKey.map((f) => f.path));
  return missingEntryPoints(findEntryPoints(finished), snapshot.paths).filter((entry) => delivered.has(entry.path));
}

/** Most chunk titles the plan note lists. */
const PLAN_NOTE_TITLES = 8;

/** The note that says how the work was split: how many chunks, and their titles in order. */
export function planNote(chunks: readonly Pick<PlanChunk, "title">[]): string {
  const shown = chunks.slice(0, PLAN_NOTE_TITLES).map((chunk, i) => `${i + 1}. ${chunk.title}`);
  const more = chunks.length > PLAN_NOTE_TITLES ? t`\n…and ${chunks.length - PLAN_NOTE_TITLES} more.` : "";
  const count = chunks.length === 1 ? t`one chunk` : t`${chunks.length} chunks`;
  return t`I've split the work into ${count}, each small enough to read and check on its own:\n${shown.join("\n")}${more}`;
}
