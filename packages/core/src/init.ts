import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { type Config, defaultConfig, emptyPlan, type Mode, type Models } from "@larkcode/schema";
import { writeAgentNotes } from "./agent-notes.js";
import { LarkCodeError } from "./errors.js";
import { type Checkpoint, GitHelper } from "./git.js";
import { ensureProjectGit, type GitignoreResult } from "./project-git.js";
import { assertNotReadOnly } from "./read-only.js";
import { HARNESS_DIR, HARNESS_FILES, HarnessStore } from "./store.js";
import { CONVENTIONS_TEMPLATE, SPEC_TEMPLATE } from "./templates.js";

/** The label of the checkpoint `init` takes, i.e. `refs/larkcode/checkpoints/init`. */
export const INIT_CHECKPOINT_LABEL = "init";

/** Options for `initHarness`. */
export interface InitOptions {
  mode?: Mode;
  /** The model for each role (see `modelsForProvider`). Unset leaves `models` empty, to be chosen later. */
  models?: Models;
  /** Replace an existing `.harness/` folder's state files. */
  force?: boolean;
  /** Also add LarkCode's section for AI coding agents to the project's AGENTS.md (see `writeAgentNotes`). */
  agentNotes?: boolean;
  /** Clock override for tests. */
  now?: () => Date;
  /** Cancels the git commands init runs. */
  signal?: AbortSignal;
}

/** What `initHarness` created. */
export interface InitResult {
  harnessDir: string;
  config: Config;
  /** True when `init` had to run `git init` because the project wasn't a repository. */
  createdRepo: boolean;
  /** What happened to the project's `.gitignore` (see `ensureGitignore`). */
  gitignore: GitignoreResult;
  checkpoint: Checkpoint;
  /** What happened to AGENTS.md, when `agentNotes` was set. */
  agentNotes?: "created" | "updated" | "unchanged";
}

/**
 * Create `.harness/` with valid state files, then take the initial checkpoint (M0's exit criterion).
 * Leaves the session in the SPEC phase, ready for the planner.
 * Throws `LarkCodeError` if `.harness/` already exists and `force` isn't set.
 */
export async function initHarness(projectRoot: string, options: InitOptions = {}): Promise<InitResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);

  const existed = await store.exists();
  if (existed && !options.force) {
    throw new LarkCodeError(`${HARNESS_DIR}/ already exists in ${root}. Use --force to start over.`);
  }
  // Starting over would replace chat.json and with it explain mode, the one thing explain mode mustn't allow.
  if (existed) await assertNotReadOnly(store, "start the session over");

  await mkdir(root, { recursive: true });
  // Before the checkpoint, so it leaves out .harness/, env files and installed packages from the start.
  const { createdRepo, gitignore } = await ensureProjectGit(root, { signal: options.signal });
  const git = new GitHelper(root, { signal: options.signal });

  try {
    const config: Config = {
      ...defaultConfig(options.mode ?? "learn"),
      ...(options.models ? { models: options.models } : {}),
    };
    await Promise.all([
      store.writeConfig(config),
      store.writePlan(emptyPlan()),
      store.writeCursor({ chunkId: null, phase: "SPEC", approvedSha: null, attempt: 0 }),
      store.writeText(HARNESS_FILES.spec, SPEC_TEMPLATE),
      store.writeText(HARNESS_FILES.conventions, CONVENTIONS_TEMPLATE),
      // A forced re-init starts a fresh log rather than appending to the old session's.
      store.writeText(HARNESS_FILES.log, ""),
    ]);
    await store.appendLog({ ts: now().toISOString(), type: "init", version: config.version, mode: config.mode });
    await store.appendLog({ ts: now().toISOString(), type: "transition", from: "INIT", to: "SPEC", chunkId: null });
    // Written before the checkpoint, so going back to it never takes the notes away.
    const agentNotes = options.agentNotes ? await writeAgentNotes(root) : undefined;

    // The snapshot can't contain its own sha, so cursor.json records it after the checkpoint is taken.
    const checkpoint = await git.checkpoint(INIT_CHECKPOINT_LABEL, "LarkCode: initial checkpoint");
    await store.writeCursor({ chunkId: null, phase: "SPEC", approvedSha: checkpoint.sha, attempt: 0 });
    await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId: null });
    return { harnessDir: store.dir, config, createdRepo, gitignore, checkpoint, ...(agentNotes ? { agentNotes } : {}) };
  } catch (err) {
    // Don't leave a half-initialized .harness/ behind that blocks the next attempt.
    if (!existed) await rm(store.dir, { recursive: true, force: true, maxRetries: 5 });
    throw err;
  }
}
