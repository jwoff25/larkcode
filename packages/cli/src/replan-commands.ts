import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  fixChunk,
  LarkCodeError,
  nextStepHint,
  phaseSummary,
  type ReplanEvent,
  reject,
  replan,
  startNewTask,
  startSmallChange,
} from "@larkcode/core";
import { msg, t, textOf } from "@larkcode/i18n";
import {
  assertNever,
  chunkName,
  type Plan,
  type PlanDiffEntry,
  type Replan,
  type ReplanProposal,
} from "@larkcode/schema";
import { continueAfterApproval } from "./chunk-commands.js";
import { openStore, providersFor } from "./command-utils.js";
import type { Io } from "./io.js";

const REASON_QUESTION = msg(
  "Why are you rejecting this chunk? (for example: too complex, wrong library; press Enter to skip) ",
);

const PROBLEM_QUESTION = msg("What is wrong with this chunk? ");

/**
 * `larkcode reject [path] [--reason <why>] [--discard-edits]`: rejects the presented chunk and shows a different
 * approach, or declines a proposed re-plan and shows the next chunk. Asks for a reason on a terminal when none is given.
 */
export async function rejectCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { reason: { type: "string" }, "discard-edits": { type: "boolean", default: false } },
  });
  if (positionals.length > 1) throw new LarkCodeError(t`reject takes at most one path`);
  const root = resolve(io.cwd, positionals[0] ?? ".");
  const store = await openStore(root, io);
  const cursor = await store.readCursor();
  let reason = values.reason;
  if (reason === undefined && (cursor.phase === "AWAIT_DECISION" || cursor.phase === "QUIZ") && io.ask)
    reason = await io.ask(textOf(REASON_QUESTION));

  const result = await reject(root, { reason, discardEdits: values["discard-edits"], signal: io.signal });
  if (result.rejected === "replan") {
    io.out(t`Kept the old LLD. Later chunks will be rewritten to fit your code as they come.`);
    if (result.nextChunk) return await continueAfterApproval(root, io, t`Your decision is saved.`);
    io.out(t`Next: ${nextStepHint("DONE")}`);
    return 0;
  }
  io.out(
    t`Rejected "${chunkName(await store.readPlan(), result.chunkId)}" and took it out of your files (${result.files.join(", ")}).`,
  );
  io.out(
    result.attempt.reason
      ? t`LarkCode will remember why ("${result.attempt.reason}") and won't offer that approach again.`
      : t`LarkCode won't offer that approach again.`,
  );
  return await continueAfterApproval(root, io, t`Your rejection is saved.`);
}

/**
 * `larkcode change <what>`: has a small change written in one chunk, with no HLD or LLD, and shows it. It starts a new
 * task, so the one before has to be finished.
 */
export async function changeCommand(args: string[], io: Io): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const request = positionals.join(" ").trim();
  if (request === "") {
    throw new LarkCodeError(
      t`change needs to know what to change, for example: larkcode change "make the title bigger"`,
    );
  }
  const store = await openStore(io.cwd, io);
  const { phase } = await store.readCursor();
  if (phase !== "SPEC" && phase !== "DONE") {
    throw new LarkCodeError(
      t`A small change starts once the current task is finished, and ${phaseSummary(phase)} ${nextStepHint(phase)}`,
    );
  }
  // Before anything of the finished task is cleared: without a model there is no change to make.
  await providersFor(store, io);
  await startNewTask(io.cwd, { signal: io.signal });
  const { title } = await startSmallChange(io.cwd, { request, change: undefined }, { signal: io.signal });
  io.out(t`Doing it in one chunk: ${title}`);
  return await continueAfterApproval(io.cwd, io, t`Your request is saved.`);
}

/**
 * `larkcode fix [path] [--problem <text>] [--discard-edits]`: sends the presented chunk back for a problem in it and
 * shows it fixed, in the same approach. Asks for the problem on a terminal when none is given.
 */
export async function fixCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { problem: { type: "string" }, "discard-edits": { type: "boolean", default: false } },
  });
  if (positionals.length > 1)
    throw new LarkCodeError(t`fix takes at most one path; quote the problem: --problem "..."`);
  const root = resolve(io.cwd, positionals[0] ?? ".");
  const store = await openStore(root, io);
  const problem = values.problem ?? (await io.ask?.(textOf(PROBLEM_QUESTION))) ?? "";
  const { chunkId } = await fixChunk(root, { problem, discardEdits: values["discard-edits"], signal: io.signal });
  io.out(
    t`Sent "${chunkName(await store.readPlan(), chunkId)}" back to be fixed. It stays in your files until the fix is ready.`,
  );
  return await continueAfterApproval(root, io, t`What you want fixed is saved.`);
}

/**
 * `larkcode replan [path] [--feedback <text>]`: at REPLAN, updates the rest of the plan for a change of direction; at
 * REPLAN_REVIEW, shows the proposed plan diff, or revises it from feedback.
 */
export async function replanCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { feedback: { type: "string" } },
  });
  if (positionals.length > 1) throw new LarkCodeError(t`replan takes at most one path`);
  const root = resolve(io.cwd, positionals[0] ?? ".");
  const store = await openStore(root, io);
  const cursor = await store.readCursor();
  if (cursor.phase === "REPLAN_REVIEW" && values.feedback === undefined) {
    const current = await store.readReplan();
    if (!current.proposal)
      throw new LarkCodeError(t`The re-plan has no proposal yet. Run "larkcode replan --feedback <changes>".`);
    printReplan(current, current.proposal, await store.readPlan(), io);
    io.out(t`Next: ${nextStepHint("REPLAN_REVIEW")}`);
    return 0;
  }
  return runReplan(root, io, values.feedback);
}

/**
 * After an approval that changed direction: re-plans the rest of the plan. A failure here doesn't undo the approval,
 * so it is reported with how to retry.
 */
export async function continueAfterDirectionChange(root: string, io: Io): Promise<number> {
  try {
    return await runReplan(root, io, undefined);
  } catch (err) {
    if (io.signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    io.err(t`larkcode: ${err.message}`);
    io.err(t`Your approval is saved. Run "larkcode replan" to try again.`);
    return 1;
  }
}

async function runReplan(root: string, io: Io, feedback: string | undefined): Promise<number> {
  const store = await openStore(root, io);
  const providerFor = await providersFor(store, io);
  const result = await replan(root, {
    providerFor,
    env: io.env,
    feedback,
    onStart: () =>
      io.out(
        feedback === undefined
          ? t`You changed direction, so LarkCode is updating the rest of the LLD...`
          : t`Revising the re-plan...`,
      ),
    onProgress: (event) => printReplanProgress(event, io),
    signal: io.signal,
  });
  if (result.outcome === "proposed") {
    printReplan(result.replan, result.proposal, await store.readPlan(), io);
    io.out(t`Next: ${nextStepHint("REPLAN_REVIEW")}`);
    return 0;
  }
  io.out(t`No later chunk depends on the change, so the LLD stays as it is.`);
  if (result.nextChunk) return await continueAfterApproval(root, io);
  io.out(t`Next: ${nextStepHint("DONE")}`);
  return 0;
}

/** Prints a proposed re-plan: what changed, the plan diff and the drift. */
export function printReplan(replan: Replan, proposal: ReplanProposal, plan: Pick<Plan, "chunks">, io: Io): void {
  const trigger = chunkName(plan, replan.chunkId);
  io.out("");
  io.out(t`Re-plan after "${trigger}". What changed:`);
  for (const reason of replan.reasons) io.out(`  - ${reason}`);
  io.out("");
  const affected = proposal.affected.map((id) => `"${chunkName(plan, id)}"`);
  io.out(t`Affected chunks: ${affected.join(", ") || t`none`}. Every other chunk stays as it was.`);
  for (const entry of proposal.diff) io.out(`  ${DIFF_MARKS[entry.kind]} ${entry.title}: ${diffNote(entry)}`);
  io.out("");
  io.out(t`New plan after "${trigger}":`);
  for (const chunk of proposal.chunks)
    io.out(t`  - ${chunk.title} (${chunk.estLines} lines: ${chunk.files.join(", ")})`);
  const { chunksModified, chunksAdded, chunksRemoved, answerKeyLines } = proposal.drift;
  io.out(
    t`Drift: ${chunksModified} modified, ${chunksAdded} added, ${chunksRemoved} removed; ${answerKeyLines} answer-key line${answerKeyLines === 1 ? "" : "s"} changed.`,
  );
}

const DIFF_MARKS: Readonly<Record<PlanDiffEntry["kind"], string>> = {
  added: "+",
  removed: "-",
  modified: "~",
  unchanged: "=",
};

function diffNote(entry: PlanDiffEntry): string {
  switch (entry.kind) {
    case "added":
    case "removed":
    case "modified":
      return entry.reason;
    case "unchanged":
      return t`regenerated, no change`;
    default:
      return assertNever(entry.kind);
  }
}

function printReplanProgress(event: ReplanEvent, io: Io): void {
  switch (event.type) {
    case "replan-writing":
      if (event.round > 1) io.out(t`  Re-planning (attempt ${event.round})...`);
      return;
    case "replan-checking":
      io.out(t`  Building after "${event.title}"...`);
      return;
    case "replan-failed":
      for (const issue of event.issues) io.out(`  ${issue.split("\n")[0] ?? ""}`);
      return;
    case "replan-oversize":
      // The line budget is the chunker's guidance only; the user doesn't need to hear about it.
      return;
    default:
      assertNever(event);
  }
}
