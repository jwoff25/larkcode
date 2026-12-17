import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  defaultTrustFile,
  type EndpointTrust,
  EndpointTrustStore,
  endpointTrust,
  guidedProviders,
  HarnessStore,
  LarkCodeError,
  loggingCalls,
  providerForRole,
  trustQuestion,
} from "@larkcode/core";
import type { ModelProvider } from "@larkcode/providers";
import type { Role } from "@larkcode/schema";
import type { Io } from "./io.js";

/** The project root from a command's only, optional, positional argument. */
export function singlePath(command: string, args: string[], io: Io): string {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  if (positionals.length > 1) throw new LarkCodeError(`${command} takes at most one path`);
  return resolve(io.cwd, positionals[0] ?? ".");
}

/** The project's `.harness/` store; throws when there is none. */
export async function openStore(root: string): Promise<HarnessStore> {
  const store = new HarnessStore(root);
  if (!(await store.exists())) throw new LarkCodeError(`No .harness/ in ${root}. Run "larkcode init" first.`);
  return store;
}

/**
 * Providers are created on first use, so a role that isn't needed doesn't need a key. The roles that design and write
 * code get the project's AGENTS.md / CLAUDE.md instructions and skills (see `guidedProviders`).
 */
export async function providersFor(store: HarnessStore, io: Io): Promise<(role: Role) => ModelProvider> {
  const config = await store.readConfig();
  const trust = cliEndpointTrust(io);
  const guided = guidedProviders(
    store.projectRoot,
    (role) => providerForRole(config, role, { env: io.env, fetch: io.fetch, trust }),
    { home: io.home ?? homedir(), env: io.env },
  );
  return (role) => loggingCalls(guided(role), role, store);
}

/** The user's allowed endpoints, asking on the terminal about a new one (and refusing it when there is none). */
export function cliEndpointTrust(io: Io): EndpointTrust {
  const store = new EndpointTrustStore(defaultTrustFile(io.env));
  const ask = io.ask;
  return endpointTrust(store, ask && ((endpoint) => askYesNo(ask, `${trustQuestion(endpoint)} Allow it? (y/N)`)));
}

/** Asks a yes/no question; only "y" or "yes" counts as yes. */
export async function askYesNo(ask: (question: string) => Promise<string>, question: string): Promise<boolean> {
  return /^\s*y(es)?\s*$/i.test(await ask(question));
}

/**
 * The planner's clarifying question as the terminal shows it: the question, then its suggested answers numbered from
 * 1 and the ways to answer. `writeSpec` reads a bare number as that suggestion.
 */
export function formatSpecQuestion(question: string, suggestions: readonly string[]): string {
  if (suggestions.length === 0) return `${question}\n(Type your answer, or press Enter to let the planner decide.)`;
  const choices = suggestions.map((suggestion, i) => `  ${i + 1}. ${suggestion}`);
  const range = suggestions.length === 1 ? "1" : `1-${suggestions.length}`;
  return [
    question,
    ...choices,
    `(Type ${range} to pick, or type your own answer. Press Enter to let the planner decide.)`,
  ].join("\n");
}
