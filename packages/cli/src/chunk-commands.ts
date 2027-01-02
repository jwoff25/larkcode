import { parseArgs } from "node:util";
import {
  back,
  type DeliveryEvent,
  goToChunk,
  isFixing,
  LarkCodeError,
  nextChunk,
  nextStepHint,
  type PresentedChunk,
  type RestartTarget,
  restartSession,
} from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { assertNever, type Chunk, type ChunkSource, chunkName, type PlanChunk } from "@larkcode/schema";
import { openStore, providersFor, resumable, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

/** `larkcode next [path]`: prepares the current chunk if needed, then shows it. */
export async function nextCommand(args: string[], io: Io): Promise<number> {
  await presentNext(singlePath("next", args, io), io);
  return 0;
}

/**
 * After an approval (or a rejection): shows the next chunk. A failure here doesn't undo the decision, so it is
 * reported with how to retry rather than as a failed decision. `saved` says what was kept.
 */
export async function continueAfterApproval(root: string, io: Io, saved = t`Your approval is saved.`): Promise<number> {
  try {
    await presentNext(root, io);
    return 0;
  } catch (err) {
    if (io.signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    io.err(t`larkcode: ${err.message}`);
    io.err(t`${saved} Run "larkcode next" to try again.`);
    return 1;
  }
}

/** `larkcode back [path] [--discard-edits] [--to <chunk>]`. */
export async function backCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { "discard-edits": { type: "boolean", default: false }, to: { type: "string" } },
  });
  const root = singlePath("back", positionals, io);
  const store = await openStore(root, io);
  if (values.to !== undefined) {
    const result = await goToChunk(root, values.to.padStart(3, "0"), { signal: io.signal });
    if (!result.moved) {
      io.out(t`"${result.reopened.title}" is already the chunk on show.`);
      return 0;
    }
    io.out(
      result.undoneChunks === 1
        ? t`Took 1 later chunk out of your files, and kept it for when you come forward again.`
        : t`Took ${result.undoneChunks} later chunks out of your files, and kept them for when you come forward again.`,
    );
    if (result.saved) io.out(t`Everything as it was is saved in the checkpoint ${result.saved.ref}.`);
    printReopened(result.reopened, io);
    return 0;
  }
  const result = await back(root, { discardEdits: values["discard-edits"], signal: io.signal });
  if (result.leftReview) {
    io.out(t`Left the review of your edits; your files are as they were.`);
  }
  if (result.undone) {
    io.out(
      t`Took "${chunkName(await store.readPlan(), result.undone.chunkId)}" out of your files (${result.undone.files.join(", ")}).`,
    );
  }
  if (result.reopened) {
    printReopened(result.reopened, io);
  } else {
    io.out(t`Back at the LLD, before the first chunk.`);
    io.out(t`Next: ${nextStepHint("PLAN_REVIEW")}`);
  }
  return 0;
}

const RESTART_TARGETS: readonly RestartTarget[] = ["plan", "spec", "fresh"];

/** `larkcode restart <plan|spec|fresh> [path]`: starts the task over from the plan, the spec or a new request. */
export async function restartCommand(args: string[], io: Io): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [target, ...rest] = positionals;
  if (!RESTART_TARGETS.includes(target as RestartTarget)) {
    throw new LarkCodeError(
      t`Say where to start over from: "larkcode restart plan", "restart spec" or "restart fresh".`,
    );
  }
  const root = singlePath("restart", rest, io);
  const result = await restartSession(root, target as RestartTarget, { signal: io.signal });
  if (!result.moved) {
    io.out(t`The session is already at ${result.phase}; nothing changed.`);
  } else {
    if (result.undoneChunks > 0)
      io.out(t`Took ${result.undoneChunks} chunk${result.undoneChunks === 1 ? "" : "s"} out of your files.`);
    if (result.saved) io.out(t`Everything as it was is saved in the checkpoint ${result.saved.ref}.`);
  }
  io.out(t`Next: ${nextStepHint(result.phase)}`);
  return 0;
}

async function presentNext(root: string, io: Io): Promise<void> {
  const store = await openStore(root, io);
  const providerFor = await providersFor(store, io);
  const presented = await resumable(root, io, t`Write the next chunk`, (journal) =>
    nextChunk(root, {
      providerFor: (role) => journal.provider(providerFor(role)),
      env: io.env,
      onProgress: (event) => printDeliveryProgress(event, io),
      signal: io.signal,
      checkCache: journal.checks,
    }),
  );
  if (presented.done) {
    io.out(t`Every remaining chunk was already in your code: the whole plan is built.`);
    io.out(t`Next: ${nextStepHint("DONE")}`);
    return;
  }
  printChunk(presented, io);
  io.out(t`Next: ${nextStepHint(presented.phase)}`);
}

function printDeliveryProgress(event: DeliveryEvent, io: Io): void {
  switch (event.type) {
    case "chunk-preparing": {
      const what = `"${event.chunk.title}"`;
      io.out(
        event.source === "alternative" && isFixing(event.chunk) ? t`Fixing ${what}...` : PREPARING[event.source](what),
      );
      return;
    }
    case "chunk-rewriting":
      if (event.round > 1) io.out(t`  Fixing the chunk (attempt ${event.round})...`);
      return;
    case "chunk-unused-support":
    case "chunk-unwired":
    case "chunk-preexisting-failure":
    case "chunk-unchecked":
    case "fix-not-the-code":
      io.out(`  ${event.message}`);
      return;
    case "chunk-building":
      io.out(t`  Building...`);
      return;
    case "chunk-rewrite-failed":
      for (const issue of event.issues) io.out(`  ${issue.split("\n")[0] ?? ""}`);
      return;
    case "chunk-oversize":
      // The line budget is the chunker's guidance only; the user doesn't need to hear about it.
      return;
    case "chunk-explaining":
      io.out(t`Explaining it...`);
      return;
    case "chunk-skipped":
      io.out(t`Skipping "${event.chunk.title}": your code already does it.`);
      return;
    default:
      assertNever(event);
  }
}

const PREPARING: Readonly<Record<ChunkSource, (what: string) => string>> = {
  "answer-key": (what) => t`Preparing ${what}...`,
  generated: (what) => t`Writing ${what}...`,
  regenerated: (what) =>
    t`Preparing ${what}. The project has changed since the plan was made, so the chunk is being rewritten to fit...`,
  alternative: (what) => t`Writing a different approach to ${what}...`,
};

/** What the user can do with the chunk they went back to: move on from an approved one, or decide on it again. */
function printReopened(reopened: PlanChunk, io: Io): void {
  if (reopened.status === "approved") {
    io.out(t`"${reopened.title}" is the chunk on show again. You approved it, so it stays approved.`);
    io.out(
      t`Next: "larkcode approve" moves on, and the chunks after it come back as you left them. If you change this chunk first, the approved chunks after it are written again and need approving again.`,
    );
    return;
  }
  io.out(t`"${reopened.title}" is waiting for your decision again.`);
  io.out(t`Next: ${nextStepHint("AWAIT_DECISION")}`);
}

function printChunk(presented: PresentedChunk, io: Io): void {
  const { chunk, planChunk, position, total } = presented;
  io.out("");
  io.out(t`${planChunk.title} (${position} of ${total})`);
  if (chunk.source === "regenerated") io.out(t`(Rewritten to fit your changes to the project.)`);
  if (chunk.source === "alternative") {
    io.out(
      isFixing(planChunk) ? t`(Fixed as you asked.)` : t`(A different approach, since you rejected the last one.)`,
    );
  }
  io.out("");
  io.out(chunk.summary);
  const summaries = new Map((chunk.fileSummaries ?? []).map((s) => [s.file, s.summary]));
  for (const change of chunk.changes) {
    io.out("");
    const about = summaries.get(change.file);
    if (about) io.out(t`About ${change.file}: ${about}`);
    io.out(change.patch.trimEnd());
  }
  printNotes(chunk, io);
  io.out("");
  io.out(t`Verify: ${chunk.verify}`);
  if (chunk.next) {
    io.out(t`After this: ${chunk.next.title}. ${chunk.next.summary} (connects via ${chunk.next.connectsVia})`);
  } else {
    io.out(t`This is the last chunk.`);
  }
}

/** Prints the chunk's hover notes and why-notes. */
export function printNotes(chunk: Chunk, io: Io): void {
  io.out("");
  io.out(t`Notes:`);
  for (const { file, range, kind, text } of chunk.annotations) {
    const lines = range.startLine === range.endLine ? `${range.startLine}` : `${range.startLine}-${range.endLine}`;
    io.out(`  ${file}:${lines} [${kind}] ${text}`);
  }
  if (chunk.whyNotes.length === 0) return;
  io.out("");
  io.out(t`Why:`);
  for (const note of chunk.whyNotes) io.out(t`  - ${note.decision}, not ${note.alternative}: ${note.reason}`);
}
