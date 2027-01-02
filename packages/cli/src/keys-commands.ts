import { parseArgs } from "node:util";
import { defaultKeysFile, GITHUB_TOKEN_ENV, keyNameFor, LarkCodeError, UserKeyStore } from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { DEFAULT_API_KEY_ENV } from "@larkcode/providers";
import type { Io } from "./io.js";

/** The variables the built-in providers read, then the GitHub token, in the order `larkcode keys` lists them. */
const PROVIDER_KEY_NAMES = [...new Set([...Object.values(DEFAULT_API_KEY_ENV), GITHUB_TOKEN_ENV])].filter(
  (name): name is string => name !== undefined,
);

/**
 * `larkcode keys [list|set|remove]`: API keys saved outside every project, so a new terminal (or the desktop app, or
 * Claude Code) finds them without an `export`. `set` asks for the key without showing it, or reads it from stdin.
 */
export async function keysCommand(args: string[], io: Io): Promise<number> {
  const [action = "list", ...rest] = args;
  const store = new UserKeyStore(defaultKeysFile(io.env));
  switch (action) {
    case "list":
      return listKeys(rest, io, store);
    case "set":
      return setKey(rest, io, store);
    case "remove":
      return removeKey(rest, io, store);
    default:
      throw new LarkCodeError(t`Unknown keys action: ${action}. Use list, set or remove.`);
  }
}

async function listKeys(args: string[], io: Io, store: UserKeyStore): Promise<number> {
  parseArgs({ args, options: {} });
  const saved = await store.read();
  const names = [...new Set([...PROVIDER_KEY_NAMES, ...Object.keys(saved).sort()])];
  const width = Math.max(...names.map((name) => name.length));
  for (const name of names) io.out(`${name.padEnd(width)}  ${keySource(name, saved, io.env)}`);
  io.out(
    t`Saved keys live in ${store.path}. Add one with "larkcode keys set anthropic" (or openai, google, github, or a variable name).`,
  );
  return 0;
}

/** Where a key comes from, in words; the value itself is never shown. */
function keySource(name: string, saved: Readonly<Record<string, string>>, env: Io["env"]): string {
  const inEnvironment = (env[name] ?? "").trim() !== "";
  if (name in saved) return inEnvironment ? t`saved (the environment's is used instead)` : t`saved`;
  return inEnvironment ? t`from the environment` : t`not set`;
}

async function setKey(args: string[], io: Io, store: UserKeyStore): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [given, extra] = positionals;
  if (given === undefined || extra !== undefined) {
    throw new LarkCodeError(
      t`keys set takes one name: a provider (anthropic, openai, google) or a variable such as MY_API_KEY. The key is asked for, or read from stdin, so it never appears in your shell history.`,
    );
  }
  const name = keyNameFor(given);
  const value = await readKey(name, io);
  await store.save(name, value);
  io.out(t`Saved ${name} in ${store.path}`);
  if ((io.env[name] ?? "").trim() !== "") {
    io.out(t`Note: ${name} is also set in this environment, and that value is used while it is set.`);
  }
  return 0;
}

/** The key, typed without echo on a terminal or piped on stdin (`pbpaste | larkcode keys set anthropic`). */
async function readKey(name: string, io: Io): Promise<string> {
  if (io.askSecret) return io.askSecret(t`Paste your ${name} (input is hidden):`);
  if (io.readStdin) return (await io.readStdin()).trim();
  throw new LarkCodeError(t`Run "larkcode keys set ${name}" in a terminal, or pipe the key to it.`);
}

async function removeKey(args: string[], io: Io, store: UserKeyStore): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [given, extra] = positionals;
  if (given === undefined || extra !== undefined) throw new LarkCodeError(t`keys remove takes one name`);
  const name = keyNameFor(given);
  io.out((await store.remove(name)) ? t`Removed the saved ${name}` : t`No ${name} is saved`);
  return 0;
}
