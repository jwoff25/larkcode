import { parseArgs } from "node:util";
import { back, type DeliveryEvent, LarkCodeError, nextChunk, nextStepHint, type PresentedChunk } from "@larkcode/core";
import { assertNever, type Chunk, type ChunkSource } from "@larkcode/schema";
import { openStore, providersFor, singlePath } from "./command-utils.js";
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
export async function continueAfterApproval(root: string, io: Io, saved = "Your approval is saved."): Promise<number> {
  try {
    await presentNext(root, io);
    return 0;
  } catch (err) {
    if (io.signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    io.err(`larkcode: ${err.message}`);
    io.err(`${saved} Run "larkcode next" to try again.`);
    return 1;
  }
}

/** `larkcode back [path] [--discard-edits]`. */
export async function backCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { "discard-edits": { type: "boolean", default: false } },
  });
  const root = singlePath("back", positionals, io);
  await openStore(root);
  const result = await back(root, { discardEdits: values["discard-edits"], signal: io.signal });
  if (result.leftReview) {
    io.out("Left the review of your edits; your files are as they were.");
  }
  if (result.undone) {
    io.out(`Took chunk ${result.undone.chunkId} out of your files (${result.undone.files.join(", ")}).`);
  }
  if (result.reopened) {
    io.out(`Chunk ${result.reopened.id} (${result.reopened.title}) is waiting for your decision again.`);
    io.out(`Next: ${nextStepHint("AWAIT_DECISION")}`);
  } else {
    io.out("Back at the plan, before the first chunk.");
    io.out(`Next: ${nextStepHint("PLAN_REVIEW")}`);
  }
  return 0;
}

async function presentNext(root: string, io: Io): Promise<void> {
  const store = await openStore(root);
  const providerFor = await providersFor(store, io);
  const presented = await nextChunk(root, {
    providerFor,
    env: io.env,
    onProgress: (event) => printDeliveryProgress(event, io),
    signal: io.signal,
  });
  if (presented.done) {
    io.out("Every remaining chunk was already in your code: the whole plan is built.");
    io.out(`Next: ${nextStepHint("DONE")}`);
    return;
  }
  printChunk(presented, io);
  io.out(`Next: ${nextStepHint(presented.phase)}`);
}

function printDeliveryProgress(event: DeliveryEvent, io: Io): void {
  switch (event.type) {
    case "chunk-preparing": {
      const what = `chunk ${event.chunk.id} of ${event.total}: ${event.chunk.title}`;
      io.out(PREPARING[event.source](what));
      return;
    }
    case "chunk-rewriting":
      if (event.round > 1) io.out(`  Rewriting the chunk (attempt ${event.round})...`);
      return;
    case "chunk-building":
      io.out("  Building...");
      return;
    case "chunk-rewrite-failed":
      for (const issue of event.issues) io.out(`  ${issue.split("\n")[0] ?? ""}`);
      return;
    case "chunk-oversize":
      // The line budget is the chunker's guidance only; the user doesn't need to hear about it.
      return;
    case "chunk-explaining":
      io.out("Explaining it...");
      return;
    case "chunk-skipped":
      io.out(`Skipping chunk ${event.chunk.id} (${event.chunk.title}): your code already does it.`);
      return;
    default:
      assertNever(event);
  }
}

const PREPARING: Readonly<Record<ChunkSource, (what: string) => string>> = {
  "answer-key": (what) => `Preparing ${what}...`,
  regenerated: (what) =>
    `Preparing ${what}. The project has changed since the plan was made, so the chunk is being rewritten to fit...`,
  alternative: (what) => `Writing a different approach to ${what}...`,
};

function printChunk(presented: PresentedChunk, io: Io): void {
  const { chunk, planChunk, position, total } = presented;
  io.out("");
  io.out(`Chunk ${chunk.id} (${position} of ${total}): ${planChunk.title}`);
  if (chunk.source === "regenerated") io.out("(Rewritten to fit your changes to the project.)");
  if (chunk.source === "alternative") io.out("(A different approach, since you rejected the last one.)");
  io.out("");
  io.out(chunk.summary);
  for (const change of chunk.changes) {
    io.out("");
    io.out(change.patch.trimEnd());
  }
  printNotes(chunk, io);
  io.out("");
  io.out(`Verify: ${chunk.verify}`);
  if (chunk.next) {
    io.out(`After this: ${chunk.next.title}. ${chunk.next.summary} (connects via ${chunk.next.connectsVia})`);
  } else {
    io.out("This is the last chunk.");
  }
}

/** Prints the chunk's hover notes and why-notes. */
export function printNotes(chunk: Chunk, io: Io): void {
  io.out("");
  io.out("Notes:");
  for (const { file, range, kind, text } of chunk.annotations) {
    const lines = range.startLine === range.endLine ? `${range.startLine}` : `${range.startLine}-${range.endLine}`;
    io.out(`  ${file}:${lines} [${kind}] ${text}`);
  }
  if (chunk.whyNotes.length === 0) return;
  io.out("");
  io.out("Why:");
  for (const note of chunk.whyNotes) io.out(`  - ${note.decision}, not ${note.alternative}: ${note.reason}`);
}
