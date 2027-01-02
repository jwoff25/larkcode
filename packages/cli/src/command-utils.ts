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
  openProjectState,
  providerForRole,
  ResumeJournal,
  showPath,
  trustQuestion,
  withModelWindows,
} from "@larkcode/core";
import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import type { Role } from "@larkcode/schema";
import type { Io } from "./io.js";

/** The project root from a command's only, optional, positional argument. */
export function singlePath(command: string, args: string[], io: Io): string {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  if (positionals.length > 1) throw new LarkCodeError(t`${command} takes at most one path`);
  return resolve(io.cwd, positionals[0] ?? ".");
}

/** The project's state, ready to use (see `openProjectState`); throws when LarkCode isn't set up in `root`. */
export async function openStore(root: string, io: Io): Promise<HarnessStore> {
  await prepareState(root, io);
  const store = new HarnessStore(root);
  if (!(await store.exists())) {
    throw new LarkCodeError(t`LarkCode isn't set up in ${root}. Run "larkcode init" there first.`);
  }
  return store;
}

/** `openProjectState`, saying on stderr what it moved, so a command's own output stays as it was. */
export async function prepareState(root: string, io: Io): Promise<void> {
  for (const notice of await openProjectState(root)) io.err(notice);
}

/** A file in the project's state folder as messages show it: absolute, with the home folder as `~`. */
export function stateFile(store: HarnessStore, file: string, io: Io): string {
  return showPath(store.path(file), io.home ?? homedir());
}

/**
 * Providers are created on first use, so a role that isn't needed doesn't need a key. The roles that design and write
 * code get the project's AGENTS.md / CLAUDE.md instructions and skills (see `guidedProviders`).
 */
export async function providersFor(store: HarnessStore, io: Io): Promise<(role: Role) => ModelProvider> {
  const config = await withModelWindows(await store.readConfig(), { env: io.env, fetch: io.fetch });
  const trust = cliEndpointTrust(io);
  // The log is innermost, so it measures the whole prompt, instructions and skills included.
  return guidedProviders(
    store.projectRoot,
    (role) => loggingCalls(providerForRole(config, role, { env: io.env, fetch: io.fetch, trust }), role, store),
    { home: io.home ?? homedir(), env: io.env },
  );
}

/**
 * Runs `step`, named `label`, with a journal of what it finishes, so that running it again after Ctrl-C or a usage
 * limit goes on from there (see `ResumeJournal`).
 */
export async function resumable<T>(
  root: string,
  io: Io,
  label: string,
  step: (journal: ResumeJournal) => Promise<T>,
): Promise<T> {
  const signal = io.signal ?? new AbortController().signal;
  const journal = await ResumeJournal.open(root, { trigger: { type: "action", label }, signal });
  try {
    const result = await step(journal);
    await journal.finish();
    return result;
  } catch (err) {
    await journal.finish(err);
    throw err;
  }
}

/** The user's allowed endpoints, asking on the terminal about a new one (and refusing it when there is none). */
export function cliEndpointTrust(io: Io): EndpointTrust {
  const store = new EndpointTrustStore(defaultTrustFile(io.env));
  const ask = io.ask;
  return endpointTrust(store, ask && ((endpoint) => askYesNo(ask, t`${trustQuestion(endpoint)} Allow it? (y/N)`)));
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
  if (suggestions.length === 0) return t`${question}\n(Type your answer, or press Enter to let the planner decide.)`;
  const choices = suggestions.map((suggestion, i) => `  ${i + 1}. ${suggestion}`);
  const range = suggestions.length === 1 ? "1" : `1-${suggestions.length}`;
  return [
    question,
    ...choices,
    t`(Type ${range} to pick, or type your own answer. Press Enter to let the planner decide.)`,
  ].join("\n");
}
