import {
  checkManualTests,
  type HarnessStore,
  LarkCodeError,
  manualTestsStatus,
  nextStepHint,
  skipManualTests,
  startManualTests,
} from "@larkcode/core";
import { msg, t, textOf } from "@larkcode/i18n";
import { chunkName, type ManualTests } from "@larkcode/schema";
import { openStore, providersFor } from "./command-utils.js";
import type { Io } from "./io.js";

const USAGE = msg(
  'verify takes no arguments (get or show the manual tests), "check <n>..." or "uncheck <n>..." with test numbers, or "skip"',
);

/**
 * `larkcode verify` gets the manual tests for the presented chunk (or shows them again) and, on a terminal, asks
 * about each one not yet checked off. `verify check <n>...` and `verify uncheck <n>...` check tests off or on again;
 * `verify skip` skips optional manual tests. In the current directory.
 */
export async function verifyCommand(args: string[], io: Io): Promise<number> {
  const [action, ...rest] = args;
  const root = io.cwd;
  const store = await openStore(root, io);
  switch (action) {
    case undefined: {
      const { manualTests } = await startManualTests(root, {
        providerFor: await providersFor(store, io),
        onProgress: () => io.out(t`Writing manual tests for the chunk...`),
        signal: io.signal,
      });
      printManualTests(store, manualTests, chunkName(await store.readPlan(), manualTests.chunkId), io);
      if (io.ask && manualTestsStatus(manualTests) !== "done") {
        printNextStep(await askEach(root, manualTests, io.ask), io);
        return 0;
      }
      printNextStep(manualTests, io);
      return 0;
    }
    case "check":
    case "uncheck": {
      const updated = await checkManualTests(root, { numbers: parseNumbers(rest), checked: action === "check" });
      printManualTests(store, updated, chunkName(await store.readPlan(), updated.chunkId), io);
      printNextStep(updated, io);
      return 0;
    }
    case "skip":
      if (rest.length > 0) throw new LarkCodeError(textOf(USAGE));
      await skipManualTests(root, { signal: io.signal });
      io.out(t`Skipped the manual tests.`);
      io.out(t`Next: ${nextStepHint("AWAIT_DECISION")}`);
      return 0;
    default:
      throw new LarkCodeError(textOf(USAGE));
  }
}

/** Asks whether each open test worked, checks off the ones that did and returns the tests afterwards. */
async function askEach(
  root: string,
  manualTests: ManualTests,
  ask: (question: string) => Promise<string>,
): Promise<ManualTests> {
  const passed: number[] = [];
  for (const [i, test] of manualTests.tests.entries()) {
    if (test.checked) continue;
    const answer = await ask(t`Did test ${i + 1} (${test.title}) work? [y/N] `);
    if (/^y(es)?$/i.test(answer.trim())) passed.push(i + 1);
  }
  return passed.length > 0 ? checkManualTests(root, { numbers: passed, checked: true }) : manualTests;
}

function printNextStep(manualTests: ManualTests, io: Io): void {
  if (manualTestsStatus(manualTests) === "done") {
    io.out(
      manualTests.tests.length === 0
        ? t`Nothing to test by hand in this chunk. Next: run "larkcode approve".`
        : t`Every manual test is checked off. Next: run "larkcode approve".`,
    );
    return;
  }
  const open = manualTests.tests.flatMap((test, i) => (test.checked ? [] : [i + 1]));
  io.out(
    t`Still to check off: ${open.join(", ")}. When a test works, run "larkcode verify check <n>...". If one fails, fix the code yourself (LarkCode reviews your edits when you approve) or "larkcode reject --reason <what failed>".`,
  );
}

/** Prints the tests as a checklist. */
function printManualTests(store: HarnessStore, manualTests: ManualTests, name: string, io: Io): void {
  io.out("");
  io.out(t`Manual tests for "${name}":`);
  if (manualTests.note) io.out(manualTests.note);
  const prerequisites = manualTests.prerequisites ?? [];
  const testData = manualTests.testData ?? [];
  if (prerequisites.length > 0 || testData.length > 0) {
    io.out("");
    io.out(t`Prerequisites (do these once, before the tests):`);
    prerequisites.forEach((step, i) => {
      io.out(`  ${i + 1}. ${step}`);
    });
    if (testData.length > 0) {
      io.out(t`  LarkCode made these files for the tests and deletes them when you're done with the tests:`);
      for (const file of testData) io.out(`    ${store.manualTestDataFile(file.path)}`);
    }
  }
  if (manualTests.tests.length > 0) {
    io.out("");
    io.out(t`Test cases:`);
  }
  manualTests.tests.forEach((test, i) => {
    io.out("");
    io.out(`${test.checked ? "[x]" : "[ ]"} ${i + 1}. ${test.title}`);
    test.steps.forEach((step, j) => {
      io.out(`      ${j + 1}) ${step}`);
    });
    io.out(t`      Expect: ${test.expected}`);
  });
}

function parseNumbers(args: readonly string[]): number[] {
  if (args.length === 0) throw new LarkCodeError(textOf(USAGE));
  return args
    .flatMap((arg) => arg.split(","))
    .map((part) => {
      const trimmed = part.trim();
      if (!/^\d+$/.test(trimmed)) throw new LarkCodeError(t`"${part}" isn't a test number. ${textOf(USAGE)}.`);
      return Number(trimmed);
    });
}
