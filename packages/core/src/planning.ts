import { resolve } from "node:path";
import type { ModelProvider } from "@stepwise/providers";
import {
  ANSWER_KEY_REF,
  ANSWER_KEY_STAGE_REF_PREFIX,
  type AnswerKey,
  type Config,
  type Plan,
  type Role,
} from "@stepwise/schema";
import { type AnswerKeyEvent, writeAnswerKey } from "./answer-key.js";
import { CheckWorktree, scrubEnv } from "./checks.js";
import { StepwiseError } from "./errors.js";
import { type FileContent, GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./session.js";
import { readProjectSnapshot, renderSnapshot } from "./snapshot.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { type PlanEvent, writePlan } from "./write-plan.js";

/** Progress reported by `planSession`, for a client to show. */
export type PlanningEvent = AnswerKeyEvent | PlanEvent | { type: "answer-key-passed"; answerKey: AnswerKey };

/** Options for `planSession`. */
export interface PlanSessionOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with. Anything that looks like a credential is removed first. */
  env: Readonly<Record<string, string | undefined>>;
  /** Required at PLAN_REVIEW: what the user wants changed in the plan. */
  feedback?: string;
  onProgress?: (event: PlanningEvent) => void;
}

/** What `planSession` produced. */
export interface PlanSessionResult {
  plan: Plan;
  answerKey: AnswerKey;
}

/**
 * Runs the hidden ANSWER_KEY phase (if it hasn't run yet) and the PLAN phase, then moves to PLAN_REVIEW. At
 * PLAN_REVIEW, rewrites the plan from `feedback` and keeps the answer key. Check commands run in a temporary
 * worktree; the user's working tree, HEAD and index are never touched.
 * @throws StepwiseError at the wrong phase, when a model fails, or when checks still fail after the last attempt.
 */
export async function planSession(projectRoot: string, options: PlanSessionOptions): Promise<PlanSessionResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const onProgress = options.onProgress ?? (() => {});
  const store = new HarnessStore(root);
  let cursor = await store.readCursor();
  requirePhase(cursor, ["ANSWER_KEY", "PLAN", "PLAN_REVIEW"], "write a plan");
  if (cursor.phase === "PLAN_REVIEW" && options.feedback === undefined) {
    throw new StepwiseError('The plan is already written. Pass --feedback to change it, or run "stepwise approve".');
  }
  if (cursor.phase !== "PLAN_REVIEW" && options.feedback !== undefined) {
    throw new StepwiseError('There is no plan to give feedback on yet. Run "stepwise plan" without --feedback first.');
  }
  const baseSha = cursor.approvedSha;
  if (baseSha === null) throw new StepwiseError('The spec has no approved checkpoint. Run "stepwise approve" first.');

  const git = new GitHelper(root, { signal: options.signal });
  const [config, spec] = await Promise.all([store.readConfig(), store.readText(HARNESS_FILES.spec)]);
  const snapshot = await git
    .listFilesAt(baseSha)
    .then((paths) => readProjectSnapshot(paths, commitReader(git, baseSha)));
  const project = renderSnapshot(snapshot);
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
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

    const revision =
      cursor.phase === "PLAN_REVIEW" && options.feedback !== undefined
        ? { plan: await store.readPlan(), feedback: options.feedback }
        : undefined;
    const checked = await writePlan({
      chunker: options.providerFor("chunker"),
      git,
      worktree,
      baseSha,
      input: { spec, project, answerKey: answerKeyFiles, budget: config.budget, revision },
      onProgress,
      signal: options.signal,
    });

    const plan: Plan = { chunks: checked.chunks };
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

/** A `FileReader` for files as committed in `sha`. */
function commitReader(git: GitHelper, sha: string): (path: string) => Promise<string> {
  return (path) => git.showFile(sha, path);
}

/** The variables that hold this config's API keys, so check commands never see them. */
function apiKeyEnvNames(config: Config): string[] {
  return Object.values(config.models).flatMap((ref) => (ref?.apiKeyEnv ? [ref.apiKeyEnv] : []));
}
