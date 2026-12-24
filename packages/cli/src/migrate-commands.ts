import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkHarness, errorMessage, HarnessStore, openProjectState } from "@larkcode/core";
import type { Io } from "./io.js";

/**
 * `larkcode migrate [path...]`: moves what older versions kept in each project's `.harness/` to the project's state
 * folder outside it, and says where every project's files are now. Fails when any project couldn't be moved.
 */
export async function migrateCommand(args: string[], io: Io): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  let failed = 0;
  for (const path of positionals.length > 0 ? positionals : ["."]) {
    const root = resolve(io.cwd, path);
    try {
      const notices = await openProjectState(root);
      const store = new HarnessStore(root);
      if (!(await store.exists())) {
        io.out(`${root}: LarkCode isn't set up here, so there is nothing to move.`);
        continue;
      }
      io.out(`${root}:`);
      for (const notice of notices) io.out(`  ${notice}`);
      if (notices.length === 0) io.out(`  Nothing to move: LarkCode's files are in ${store.dir}.`);
      const problems = await checkHarness(root);
      if (problems.length > 0) {
        io.out(`  ${problems.length} of its files need repair, as they did before: run "larkcode recover ${path}".`);
      }
    } catch (err) {
      failed += 1;
      io.err(`${root}: couldn't be moved: ${errorMessage(err)}`);
    }
  }
  return failed === 0 ? 0 : 1;
}
