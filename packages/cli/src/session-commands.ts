import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  approve,
  HARNESS_FILES,
  HarnessStore,
  nextStepHint,
  type PlanningEvent,
  planSession,
  providerForRole,
  StepwiseError,
  writeSpec,
} from "@stepwise/core";
import type { ModelProvider } from "@stepwise/providers";
import { assertNever, type CheckCommands, type Plan, type Role } from "@stepwise/schema";
import type { Io } from "./io.js";

/** `stepwise spec <request>` or `stepwise spec --feedback <text>`, in the current directory. */
export async function specCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { feedback: { type: "string" } },
  });
  const request = positionals.join(" ").trim();
  if (values.feedback !== undefined && request !== "") {
    throw new StepwiseError("spec takes either a request or --feedback, not both");
  }
  if (values.feedback === undefined && request === "") {
    throw new StepwiseError('spec needs a request, for example: stepwise spec "a CLI that counts words in a file"');
  }
  const root = io.cwd;
  const store = await openStore(root);
  const providerFor = await providersFor(store, io);
  const source =
    values.feedback !== undefined
      ? { kind: "feedback" as const, feedback: values.feedback }
      : { kind: "request" as const, request };

  io.out(source.kind === "request" ? "Asking the planner about your request..." : "Revising the spec...");
  const result = await writeSpec(root, source, { providerFor, ask: io.ask, signal: io.signal });
  io.out(`Wrote .harness/${HARNESS_FILES.spec}: ${result.draft.title}`);
  io.out(`Proposed checks: ${formatChecks(result.draft.checks)}`);
  io.out(`Next: ${nextStepHint("SPEC_REVIEW")}`);
  return 0;
}

/** `stepwise approve [path]`. */
export async function approveCommand(args: string[], io: Io): Promise<number> {
  const root = singlePath("approve", args, io);
  await openStore(root);
  const result = await approve(root, { signal: io.signal });
  switch (result.approved) {
    case "spec":
      io.out(`Approved the spec. Checkpoint ${result.checkpoint.sha.slice(0, 12)} at ${result.checkpoint.ref}`);
      io.out(
        hasAnyCheck(result.checks)
          ? `"stepwise plan" will write a hidden answer key and run these commands on it in a temporary copy of the project: ${formatChecks(result.checks ?? {})}`
          : '"stepwise plan" will write a hidden answer key. No check commands are set, so nothing will be built or tested.',
      );
      io.out(`Next: ${nextStepHint("ANSWER_KEY")}`);
      return 0;
    case "plan":
      io.out(
        `Approved the plan (${result.chunkCount} chunks). First up: ${result.firstChunk.id} ${result.firstChunk.title}`,
      );
      io.out(`Next: ${nextStepHint("GENERATE_CHUNK")}`);
      return 0;
    default:
      return assertNever(result);
  }
}

/** `stepwise plan [path] [--feedback <text>]`. Shows the plan when it is already written and no feedback is given. */
export async function planCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { feedback: { type: "string" } },
  });
  if (positionals.length > 1) throw new StepwiseError("plan takes at most one path");
  const root = resolve(io.cwd, positionals[0] ?? ".");
  const store = await openStore(root);
  const cursor = await store.readCursor();
  const isPlanned = !["INIT", "SPEC", "SPEC_REVIEW", "ANSWER_KEY", "PLAN"].includes(cursor.phase);
  if (isPlanned && values.feedback === undefined) {
    const [plan, answerKey] = await Promise.all([store.readPlan(), store.readAnswerKey()]);
    printPlan(plan, answerKey.stages[0]?.build === "passed", io);
    io.out(`Next: ${nextStepHint(cursor.phase)}`);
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
  printPlan(result.plan, result.answerKey.stages[0]?.build === "passed", io);
  io.out(`Next: ${nextStepHint("PLAN_REVIEW")}`);
  return 0;
}

/** `stepwise status [path]`. */
export async function statusCommand(args: string[], io: Io): Promise<number> {
  const root = singlePath("status", args, io);
  const store = await openStore(root);
  const [cursor, plan] = await Promise.all([store.readCursor(), store.readPlan()]);
  io.out(`Phase: ${cursor.phase}`);
  if (plan.chunks.length > 0) {
    const current = cursor.chunkId === null ? "" : `, at chunk ${cursor.chunkId}`;
    io.out(`Plan: ${plan.chunks.length} chunks${current}`);
  }
  io.out(`Next: ${nextStepHint(cursor.phase)}`);
  return 0;
}

function singlePath(command: string, args: string[], io: Io): string {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  if (positionals.length > 1) throw new StepwiseError(`${command} takes at most one path`);
  return resolve(io.cwd, positionals[0] ?? ".");
}

async function openStore(root: string): Promise<HarnessStore> {
  const store = new HarnessStore(root);
  if (!(await store.exists())) throw new StepwiseError(`No .harness/ in ${root}. Run "stepwise init" first.`);
  return store;
}

/** Providers are created on first use, so a role that isn't needed doesn't need a key. */
async function providersFor(store: HarnessStore, io: Io): Promise<(role: Role) => ModelProvider> {
  const config = await store.readConfig();
  return (role) => providerForRole(config, role, { env: io.env, fetch: io.fetch });
}

function printProgress(event: PlanningEvent, io: Io): void {
  switch (event.type) {
    case "answer-key-writing":
      io.out(
        event.round === 1 ? "Writing the answer key (hidden)..." : `Fixing the answer key (attempt ${event.round})...`,
      );
      return;
    case "answer-key-failed":
      io.out(`  ${firstLine(event.problem)}`);
      return;
    case "answer-key-passed": {
      const { files, checks } = event.answerKey;
      io.out(
        `Answer key ready: ${files.length} file${files.length === 1 ? "" : "s"}, build ${checks.build}, tests ${checks.test}.`,
      );
      return;
    }
    case "plan-writing":
      io.out(event.round === 1 ? "Planning the chunks..." : `Re-planning (attempt ${event.round})...`);
      return;
    case "plan-checking":
      io.out(`  Building after chunk ${event.chunkId} of ${event.total}...`);
      return;
    case "plan-failed":
      for (const issue of event.issues) io.out(`  ${firstLine(issue)}`);
      return;
    default:
      assertNever(event);
  }
}

function printPlan(plan: Plan, isBuildChecked: boolean, io: Io): void {
  const total = plan.chunks.reduce((sum, chunk) => sum + chunk.estLines, 0);
  io.out(`Plan: ${plan.chunks.length} chunks, ${total} changed lines`);
  for (const chunk of plan.chunks) {
    const tag = chunk.boilerplate ? " [boilerplate]" : "";
    io.out(`  ${chunk.id}  ${chunk.title}${tag} (${chunk.estLines} lines: ${chunk.files.join(", ")})`);
    io.out(`       ${chunk.intent}`);
  }
  io.out(
    isBuildChecked
      ? "The project builds after every chunk, applied in order."
      : "No build command is set, so the chunks weren't build-checked.",
  );
}

function formatChecks(checks: CheckCommands): string {
  const parts = (["setup", "build", "test"] as const).flatMap((step) => {
    const command = checks[step];
    return command ? [`${step} \`${command.join(" ")}\``] : [];
  });
  return parts.length > 0 ? parts.join(", ") : "none";
}

function hasAnyCheck(checks: CheckCommands | undefined): boolean {
  return checks !== undefined && (checks.setup ?? checks.build ?? checks.test) !== undefined;
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}
