import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { PlanChunk } from "@larkcode/schema";
import { startSmallChange } from "./chat.js";
import { smallChangeOf } from "./chunk-plan.js";
import { LarkCodeError } from "./errors.js";
import type { SessionOptions } from "./phases.js";
import { type RestartResult, restartSession } from "./restart.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";

/** What `redoSmallChange` did. */
export interface RedoneChange {
  /** How the old try was taken out. */
  restart: RestartResult;
  /** The chunk to write now. */
  chunk: PlanChunk;
}

/**
 * Does a small change again from the start with what the user now says about it (`note`), still in one chunk: it had
 * no design or plan the first time, and wanting it done differently doesn't make it bigger. The old try is taken out
 * of the user's files and kept in a checkpoint (see `restartSession`), and the session ends at GENERATE_CHUNK.
 * @throws LarkCodeError when the task isn't a small change.
 */
export async function redoSmallChange(
  projectRoot: string,
  note: string,
  options: SessionOptions = {},
): Promise<RedoneChange> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const [plan, request] = await Promise.all([store.readPlan(), store.readText(HARNESS_FILES.request)]);
  const before = smallChangeOf(plan);
  if (!before)
    throw new LarkCodeError(t`This task has a plan of its own, so it can't be done again as a small change.`);
  // Fixes asked for meanwhile are no part of the small change, so they outlive its first try.
  const restart = await restartSession(root, "fresh", { ...options, keepsFixes: true });
  const chunk = await startSmallChange(
    root,
    {
      request: `${request.trim()}\n\n${note.trim()}`,
      change: {
        title: before.title,
        brief:
          `${before.intent.trim()}\n\nThe user saw a first try at this, which is gone from the project, and said what ` +
          `they want instead. Where the two differ, this wins:\n${note.trim()}`,
        files: before.files,
        verify: before.verify,
        checks: null,
      },
      estimatedLines: before.estLines,
    },
    options,
  );
  return { restart, chunk };
}
