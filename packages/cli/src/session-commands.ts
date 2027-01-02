import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  approve,
  CHUNK_EDIT_PHASES,
  chunkLineLimit,
  HARNESS_FILES,
  type HarnessStore,
  LarkCodeError,
  nextStepHint,
  type PlanningEvent,
  planSession,
  writeSpec,
} from "@larkcode/core";
import { t } from "@larkcode/i18n";
import {
  type AnswerKey,
  assertNever,
  type CheckCommands,
  chunkName,
  isJustInTime,
  type Phase,
  type Plan,
  type PlanChunk,
  type Review,
  type Stage,
} from "@larkcode/schema";
import { continueAfterApproval } from "./chunk-commands.js";
import { formatSpecQuestion, openStore, providersFor, singlePath, stateFile } from "./command-utils.js";
import type { Io } from "./io.js";
import { continueAfterDirectionChange } from "./replan-commands.js";
import { printReconcileProgress, printReview } from "./review-commands.js";

/** `larkcode spec <request>` or `larkcode spec --feedback <text>`, in the current directory. */
export async function specCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { feedback: { type: "string" } },
  });
  const request = positionals.join(" ").trim();
  if (values.feedback !== undefined && request !== "") {
    throw new LarkCodeError(t`spec takes either a request or --feedback, not both`);
  }
  if (values.feedback === undefined && request === "") {
    throw new LarkCodeError(t`spec needs a request, for example: larkcode spec "a CLI that counts words in a file"`);
  }
  const root = io.cwd;
  const store = await openStore(root, io);
  const providerFor = await providersFor(store, io);
  const source =
    values.feedback !== undefined
      ? { kind: "feedback" as const, feedback: values.feedback }
      : { kind: "request" as const, request };

  const ask = io.ask;
  const result = await writeSpec(root, source, {
    providerFor,
    ask: ask && ((question, suggestions) => ask(formatSpecQuestion(question, suggestions))),
    signal: io.signal,
    onStart: () =>
      io.out(source.kind === "request" ? t`Asking the planner about your request...` : t`Revising the HLD...`),
  });
  io.out(t`Wrote the High Level Design (${stateFile(store, HARNESS_FILES.spec, io)}): ${result.draft.title}`);
  io.out(t`Proposed checks: ${formatChecks(result.draft.checks)}`);
  io.out(t`Next: ${nextStepHint("SPEC_REVIEW")}`);
  return 0;
}

/** `larkcode approve [path]`. */
export async function approveCommand(args: string[], io: Io): Promise<number> {
  const root = singlePath("approve", args, io);
  const store = await openStore(root, io);
  const providerFor = await providersFor(store, io);
  const result = await approve(root, {
    signal: io.signal,
    reconcile: { providerFor, env: io.env, onProgress: (event) => printReconcileProgress(event, io) },
  });
  switch (result.approved) {
    case "spec":
      io.out(t`Approved the HLD. Checkpoint ${result.checkpoint.sha.slice(0, 12)} at ${result.checkpoint.ref}`);
      io.out(
        (await store.readConfig()).chunking !== "answer-key"
          ? hasAnyCheck(result.checks)
            ? t`"larkcode lld" will write the Low Level Design and the chunks. Each chunk must pass these commands, run in a temporary copy of the project, before you see it: ${formatChecks(result.checks ?? {})}`
            : t`"larkcode lld" will write the Low Level Design and the chunks. No check commands are set, so chunks will not be built or tested.`
          : hasAnyCheck(result.checks)
            ? t`"larkcode lld" will write a hidden answer key and run these commands on it in a temporary copy of the project: ${formatChecks(result.checks ?? {})}`
            : t`"larkcode lld" will write a hidden answer key. No check commands are set, so nothing will be built or tested.`,
      );
      io.out(t`Next: ${nextStepHint("ANSWER_KEY")}`);
      return 0;
    case "plan":
      io.out(t`Approved the LLD (${result.chunkCount} chunks).`);
      return await continueAfterApproval(root, io);
    case "review-pending":
      printReview(result.review, await store.readPlan(), io);
      io.out(t`Next: ${nextStepHint("RECONCILE")}`);
      return 0;
    case "chunk": {
      const plan = await store.readPlan();
      if (result.review) printReview(result.review, plan, io, { approved: true });
      if (result.wasApproved)
        io.out(t`Moving on from "${chunkName(plan, result.chunkId)}", which you'd already approved.`);
      else
        io.out(
          t`Approved "${chunkName(plan, result.chunkId)}". Checkpoint ${result.checkpoint.sha.slice(0, 12)} at ${result.checkpoint.ref}`,
        );
      if (result.commit.outcome === "committed") {
        io.out(
          t`Committed it to your branch as ${result.commit.sha.slice(0, 7)}. Undo it any time with "larkcode revert".`,
        );
      }
      if (result.commitWarning) io.out(result.commitWarning);
      if (result.hasEdits) io.out(t`Your own changes are kept in the checkpoint, and later chunks build on them.`);
      for (const chunk of skippedLater(result.review))
        io.out(t`"${chunkName(plan, chunk)}" will be skipped: you've already written it.`);
      if (result.replanning) return await continueAfterDirectionChange(root, io);
      if (result.nextChunk) return await continueAfterApproval(root, io);
      io.out(t`That was the last chunk: the whole plan is built.`);
      io.out(t`Next: ${nextStepHint("DONE")}`);
      return 0;
    }
    case "replan":
      io.out(t`Updated the LLD.`);
      if (result.nextChunk) return await continueAfterApproval(root, io);
      io.out(t`The re-plan left no chunks to do: the whole plan is built.`);
      io.out(t`Next: ${nextStepHint("DONE")}`);
      return 0;
    default:
      return assertNever(result);
  }
}

/** `larkcode plan [path] [--feedback <text>]`. Shows the plan when it is already written and no feedback is given. */
export async function planCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { feedback: { type: "string" } },
  });
  if (positionals.length > 1) throw new LarkCodeError(t`lld takes at most one path`);
  const root = resolve(io.cwd, positionals[0] ?? ".");
  const store = await openStore(root, io);
  const cursor = await store.readCursor();
  const isPlanned = !["INIT", "SPEC", "SPEC_REVIEW", "ANSWER_KEY", "PLAN"].includes(cursor.phase);
  if (isPlanned && values.feedback === undefined) {
    const [plan, answerKey] = await Promise.all([store.readPlan(), store.readAnswerKey()]);
    printPlan(store, plan, answerKey, io);
    io.out(t`Next: ${nextStepHint(cursor.phase)}`);
    return 0;
  }

  const providerFor = await providersFor(store, io);
  const result = await planSession(root, {
    providerFor,
    env: io.env,
    feedback: values.feedback,
    onProgress: (event) => printProgress(event, io),
    signal: io.signal,
  });
  printPlan(store, result.plan, result.answerKey, io);
  io.out(t`Next: ${nextStepHint("PLAN_REVIEW")}`);
  return 0;
}

/** `larkcode status [path] [--json]`. */
export async function statusCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false } },
  });
  const root = singlePath("status", positionals, io);
  const store = await openStore(root, io);
  if (values.json) {
    io.out(JSON.stringify(await sessionStatus(store), null, 2));
    return 0;
  }
  for (const line of await statusLines(store)) io.out(line);
  return 0;
}

/** Where the session is and what to do next, as `larkcode status` prints it. */
export async function statusLines(store: HarnessStore): Promise<string[]> {
  const status = await sessionStatus(store);
  const lines = [t`Phase: ${status.phase}`];
  if ((await store.readChat()).mode === "explain") {
    lines.push(t`Chat mode: explain (read-only: nothing may change; "larkcode chat-mode code" leaves it)`);
  }
  const { plan, chunk } = status;
  if (plan.total > 0) {
    const current = chunk ? t`, at "${chunk.title}"` : "";
    const skippedText = plan.skipped > 0 ? t`, ${plan.skipped} skipped (you wrote them)` : "";
    lines.push(t`Plan: ${plan.total} chunks, ${plan.approved} approved${skippedText}${current}`);
  }
  if (chunk && CHUNK_EDIT_PHASES.includes(status.phase)) {
    lines.push(t`This chunk changes ${chunk.files.join(", ")} (line budget ${chunk.lineBudget}).`);
  }
  lines.push(t`Next: ${status.next}`, t`LarkCode's files for this project: ${store.dir}`);
  return lines;
}

/** `larkcode status --json`: a stable shape for scripts and agent tools. */
async function sessionStatus(store: HarnessStore): Promise<{
  phase: Phase;
  plan: { total: number; approved: number; skipped: number };
  chunk: { id: string; title: string; status: PlanChunk["status"]; files: string[]; lineBudget: number } | null;
  next: string;
  /** Where LarkCode keeps the project's files, such as spec.md: outside the project. */
  stateDir: string;
}> {
  const [cursor, plan, config] = await Promise.all([store.readCursor(), store.readPlan(), store.readConfig()]);
  const count = (status: PlanChunk["status"]) => plan.chunks.filter((chunk) => chunk.status === status).length;
  const chunk = plan.chunks.find((c) => c.id === cursor.chunkId);
  return {
    phase: cursor.phase,
    plan: { total: plan.chunks.length, approved: count("approved"), skipped: count("skipped") },
    chunk: chunk
      ? {
          id: chunk.id,
          title: chunk.title,
          status: chunk.status,
          files: chunk.files,
          lineBudget: chunkLineLimit(chunk, config.budget),
        }
      : null,
    next: nextStepHint(cursor.phase),
    stateDir: store.dir,
  };
}

function printProgress(event: PlanningEvent, io: Io): void {
  switch (event.type) {
    case "answer-key-writing":
      io.out(
        event.round === 1
          ? t`Writing the answer key (hidden)...`
          : t`Fixing the answer key (attempt ${event.round})...`,
      );
      return;
    case "answer-key-failed":
      io.out(`  ${firstLine(event.problem)}`);
      return;
    case "answer-key-passed": {
      const { files, checks } = event.answerKey;
      io.out(
        t`Answer key ready: ${files.length} file${files.length === 1 ? "" : "s"}, build ${checks.build}, tests ${checks.test}.`,
      );
      return;
    }
    case "plan-writing":
      io.out(event.round === 1 ? t`Planning the chunks...` : t`Re-planning (attempt ${event.round})...`);
      return;
    case "plan-outlining":
      io.out(t`Planning the chunks...`);
      return;
    case "plan-checking":
      io.out(t`  Building after "${event.title}"...`);
      return;
    case "plan-failed":
      for (const issue of event.issues) io.out(`  ${firstLine(issue)}`);
      return;
    case "answer-key-unchecked":
    case "plan-unchecked":
      io.out(t`Warning: ${event.message}`);
      return;
    case "plan-oversize":
      // The line budget is the chunker's guidance only; the user doesn't need to hear about it.
      return;
    default:
      assertNever(event);
  }
}

function printPlan(store: HarnessStore, plan: Plan, answerKey: AnswerKey, io: Io): void {
  const total = plan.chunks.reduce((sum, chunk) => sum + chunk.estLines, 0);
  const estimate = isJustInTime(answerKey) ? t`about ` : "";
  if (isJustInTime(answerKey)) {
    io.out(t`Low Level Design: ${stateFile(store, HARNESS_FILES.lld, io)} (file structure, diagrams, schemas)`);
  }
  io.out(t`Plan: ${plan.chunks.length} chunks, ${estimate}${total} changed lines`);
  for (const [i, chunk] of plan.chunks.entries()) {
    const tag = `${chunk.boilerplate ? t` [boilerplate]` : ""}${statusTag(chunk)}`;
    io.out(t`  ${i + 1}. ${chunk.title}${tag} (${chunk.estLines} lines: ${chunk.files.join(", ")})`);
    io.out(`       ${chunk.intent}`);
  }
  io.out(
    isJustInTime(answerKey)
      ? t`Each chunk is written when you reach it, and shown only once the project builds with it.`
      : buildSummary(plan, answerKey.stages),
  );
}

/** One line on how the plan's build checks went. */
function buildSummary(plan: Plan, stages: readonly Stage[]): string {
  const failed = stages.find((stage) => stage.build === "failed");
  if (failed !== undefined) {
    return t`The project builds up to "${chunkName(plan, failed.chunkId)}", which failed its build check; later chunks are unchecked.`;
  }
  return stages[0]?.build === "passed"
    ? t`The project builds after every chunk, applied in order.`
    : t`No build command is set, so the chunks weren't build-checked.`;
}

/** Shows where delivery is; a pending chunk, the only status before delivery starts, gets no tag. */
function statusTag(chunk: PlanChunk): string {
  return chunk.status === "pending" ? "" : ` [${chunk.status}]`;
}

/** Later chunks the review found the user had written in full. */
function skippedLater(review: Review | undefined): string[] {
  return (review?.items ?? []).flatMap((item) =>
    item.category === "early-work" && item.completeness === "full" ? [item.chunkId] : [],
  );
}

function formatChecks(checks: CheckCommands): string {
  const parts = (["setup", "build", "test", "pictures"] as const).flatMap((step) => {
    const command = checks[step];
    return command ? [`${step} \`${command.join(" ")}\``] : [];
  });
  return parts.length > 0 ? parts.join(", ") : t`none`;
}

function hasAnyCheck(checks: CheckCommands | undefined): boolean {
  return checks !== undefined && (checks.setup ?? checks.build ?? checks.test) !== undefined;
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}
