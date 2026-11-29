import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { HarnessStore, providerForRole, StepwiseError } from "@stepwise/core";
import type { ModelProvider } from "@stepwise/providers";
import type { Role } from "@stepwise/schema";
import type { Io } from "./io.js";

/** The project root from a command's only, optional, positional argument. */
export function singlePath(command: string, args: string[], io: Io): string {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  if (positionals.length > 1) throw new StepwiseError(`${command} takes at most one path`);
  return resolve(io.cwd, positionals[0] ?? ".");
}

/** The project's `.harness/` store; throws when there is none. */
export async function openStore(root: string): Promise<HarnessStore> {
  const store = new HarnessStore(root);
  if (!(await store.exists())) throw new StepwiseError(`No .harness/ in ${root}. Run "stepwise init" first.`);
  return store;
}

/** Providers are created on first use, so a role that isn't needed doesn't need a key. */
export async function providersFor(store: HarnessStore, io: Io): Promise<(role: Role) => ModelProvider> {
  const config = await store.readConfig();
  return (role) => providerForRole(config, role, { env: io.env, fetch: io.fetch });
}
