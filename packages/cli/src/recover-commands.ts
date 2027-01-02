import { parseArgs } from "node:util";
import {
  checkHarness,
  describeCheckpoint,
  findRestorePoint,
  isRepairable,
  LarkCodeError,
  recoverHarness,
} from "@larkcode/core";
import { t, textOf } from "@larkcode/i18n";
import { HARNESS_REPAIR_HINTS, type HarnessProblem, RecoveryMethodSchema } from "@larkcode/schema";
import { openStore, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

/**
 * `larkcode recover [repair|restore|reset] [path]`: with no method, lists what is broken in LarkCode's files and the
 * ways out; with one, recovers that way after backing the old files up.
 */
export async function recoverCommand(args: string[], io: Io): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [first, ...rest] = positionals;
  const method = RecoveryMethodSchema.safeParse(first);
  const root = singlePath("recover", method.success ? rest : positionals, io);
  await openStore(root, io);
  if (method.success) {
    for (const notice of await recoverHarness(root, method.data, { signal: io.signal })) io.out(notice);
    return 0;
  }
  if (first !== undefined && positionals.length > 1) {
    throw new LarkCodeError(t`Say how to recover: "larkcode recover repair", "recover restore" or "recover reset".`);
  }
  const problems = await checkHarness(root);
  if (problems.length === 0) {
    io.out(t`LarkCode's files are fine; nothing to recover.`);
    return 0;
  }
  for (const line of describeProblems(problems)) io.out(line);
  const point = problems.every(isRepairable) ? undefined : await findRestorePoint(root, { signal: io.signal });
  io.out("");
  if (problems.some(isRepairable)) io.out(t`  larkcode recover repair    Fix what can be fixed in place`);
  if (point)
    io.out(t`  larkcode recover restore   Restore LarkCode's files from the checkpoint ${describeCheckpoint(point)}`);
  io.out(t`  larkcode recover reset     Remove LarkCode's files and set the project up again`);
  io.out(t`Each one saves the old files first and leaves your code as it is.`);
  return 1;
}

/** One line per problem, with what a repair would do about it. */
export function describeProblems(problems: readonly HarnessProblem[]): string[] {
  return problems.map(
    (problem) => `${problem.file} ${problem.message}\n  ${textOf(HARNESS_REPAIR_HINTS[problem.repair])}`,
  );
}
