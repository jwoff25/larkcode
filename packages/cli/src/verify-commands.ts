import {
  checkManualTests,
  manualTestsStatus,
  nextStepHint,
  StepwiseError,
  skipManualTests,
  startManualTests,
} from "@stepwise/core";
import type { ManualTests } from "@stepwise/schema";
import { openStore, providersFor } from "./command-utils.js";
import type { Io } from "./io.js";

const USAGE =
  'verify takes no arguments (get or show the manual tests), "check <n>..." or "uncheck <n>..." with test numbers, or "skip"';

/**
 * `stepwise verify` gets the manual tests for the presented chunk (or shows them again) and, on a terminal, asks
 * about each one not yet checked off. `verify check <n>...` and `verify uncheck <n>...` check tests off or on again;
 * `verify skip` skips optional manual tests. In the current directory.
 */
export async function verifyCommand(args: string[], io: Io): Promise<number> {
  const [action, ...rest] = args;
  const root = io.cwd;
  switch (action) {
    case undefined: {
      const { manualTests } = await startManualTests(root, {
        providerFor: await providersFor(await openStore(root), io),
        onProgress: () => io.out("Writing manual tests for the chunk..."),
        signal: io.signal,
      });
      printManualTests(manualTests, io);
      if (io.ask && manualTestsStatus(manualTests) !== "done") return askEach(root, manualTests, io);
      printNextStep(manualTests, io);
      return 0;
    }
    case "check":
    case "uncheck": {
      const updated = await checkManualTests(root, { numbers: parseNumbers(rest), checked: action === "check" });
      printManualTests(updated, io);
      printNextStep(updated, io);
      return 0;
    }
    case "skip":
      if (rest.length > 0) throw new StepwiseError(USAGE);
      await skipManualTests(root, { signal: io.signal });
      io.out("Skipped the manual tests.");
      io.out(`Next: ${nextStepHint("AWAIT_DECISION")}`);
      return 0;
    default:
      throw new StepwiseError(USAGE);
  }
}

/** Asks whether each open test worked and checks off the ones that did. */
async function askEach(root: string, manualTests: ManualTests, io: Io): Promise<number> {
  const ask = io.ask;
  if (!ask) throw new Error("askEach: no terminal to ask on");
  const passed: number[] = [];
  io.out("");
  for (const [i, test] of manualTests.tests.entries()) {
    if (test.checked) continue;
    const answer = await ask(`Did test ${i + 1} (${test.title}) work? [y/N] `);
    if (/^y(es)?$/i.test(answer.trim())) passed.push(i + 1);
  }
  const updated = passed.length > 0 ? await checkManualTests(root, { numbers: passed, checked: true }) : manualTests;
  io.out("");
  printNextStep(updated, io);
  return 0;
}

function printNextStep(manualTests: ManualTests, io: Io): void {
  if (manualTestsStatus(manualTests) === "done") {
    io.out(
      manualTests.tests.length === 0
        ? 'Nothing to test by hand in this chunk. Next: run "stepwise approve".'
        : 'Every manual test is checked off. Next: run "stepwise approve".',
    );
    return;
  }
  const open = manualTests.tests.flatMap((test, i) => (test.checked ? [] : [i + 1]));
  io.out(
    `Still to check off: ${open.join(", ")}. When a test works, run "stepwise verify check <n>...". If one fails, ` +
      'fix the code yourself (LarkCode reviews your edits when you approve) or "stepwise reject --reason <what failed>".',
  );
}

/** Prints the tests as a checklist. */
export function printManualTests(manualTests: ManualTests, io: Io): void {
  io.out("");
  io.out(`Manual tests for chunk ${manualTests.chunkId}:`);
  if (manualTests.note) io.out(manualTests.note);
  manualTests.tests.forEach((test, i) => {
    io.out("");
    io.out(`${test.checked ? "[x]" : "[ ]"} ${i + 1}. ${test.title}`);
    test.steps.forEach((step, j) => {
      io.out(`      ${j + 1}) ${step}`);
    });
    io.out(`      Expect: ${test.expected}`);
  });
}

function parseNumbers(args: readonly string[]): number[] {
  if (args.length === 0) throw new StepwiseError(USAGE);
  return args
    .flatMap((arg) => arg.split(","))
    .map((part) => {
      const trimmed = part.trim();
      if (!/^\d+$/.test(trimmed)) throw new StepwiseError(`"${part}" isn't a test number. ${USAGE}.`);
      return Number(trimmed);
    });
}
