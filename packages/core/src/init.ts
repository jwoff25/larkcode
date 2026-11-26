import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { type Config, defaultConfig, emptyPlan, type Mode } from "@stepwise/schema";
import { StepwiseError } from "./errors.js";
import { GitHelper } from "./git.js";
import { HARNESS_DIR, HARNESS_FILES, HarnessStore } from "./store.js";
import { CONVENTIONS_TEMPLATE, SPEC_TEMPLATE } from "./templates.js";

export const INIT_CHECKPOINT_LABEL = "init";

export interface InitOptions {
  mode?: Mode;
  /** Replace an existing `.harness/` folder's state files. */
  force?: boolean;
  /** Clock override for tests. */
  now?: () => Date;
}

export interface InitResult {
  harnessDir: string;
  config: Config;
  /** True when `init` had to run `git init` because the project wasn't a repository. */
  createdRepo: boolean;
  checkpoint: { sha: string; ref: string };
}

/**
 * Create `.harness/` with valid state files, then take the initial checkpoint (M0's exit criterion).
 * Leaves the session in the SPEC phase, ready for the planner.
 */
export async function initHarness(projectRoot: string, options: InitOptions = {}): Promise<InitResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);

  const existed = await store.exists();
  if (existed && !options.force) {
    throw new StepwiseError(`${HARNESS_DIR}/ already exists in ${root}. Use --force to start over.`);
  }

  await mkdir(root, { recursive: true });
  const git = new GitHelper(root);
  const createdRepo = !(await git.isRepo());
  if (createdRepo) await git.init();

  try {
    const config = defaultConfig(options.mode ?? "learn");
    await store.writeConfig(config);
    await store.writePlan(emptyPlan());
    await store.writeCursor({ chunkId: null, phase: "SPEC", approvedSha: null, attempt: 0 });
    await store.writeText(HARNESS_FILES.spec, SPEC_TEMPLATE);
    await store.writeText(HARNESS_FILES.conventions, CONVENTIONS_TEMPLATE);
    // A forced re-init starts a fresh log rather than appending to the old session's.
    await store.writeText(HARNESS_FILES.log, "");
    await store.appendLog({ ts: now().toISOString(), type: "init", version: config.version, mode: config.mode });
    await store.appendLog({ ts: now().toISOString(), type: "transition", from: "INIT", to: "SPEC", chunkId: null });

    // The snapshot can't contain its own sha, so cursor.json records it after the checkpoint is taken.
    const checkpoint = await git.checkpoint(INIT_CHECKPOINT_LABEL, "stepwise: initial checkpoint");
    await store.writeCursor({ chunkId: null, phase: "SPEC", approvedSha: checkpoint.sha, attempt: 0 });
    await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId: null });
    return { harnessDir: store.dir, config, createdRepo, checkpoint };
  } catch (err) {
    // Don't leave a half-initialized .harness/ behind that blocks the next attempt.
    if (!existed) await rm(store.dir, { recursive: true, force: true });
    throw err;
  }
}
