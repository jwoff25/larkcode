import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { t } from "@larkcode/i18n";
import { DEFAULT_API_KEY_ENV } from "@larkcode/providers";
import { EnvVarNameSchema, type SetupProvider, SetupProviderSchema } from "@larkcode/schema";
import { z } from "zod";
import { isSecretEnvName } from "./checks.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { GITHUB_TOKEN_ENV } from "./github.js";
import { atomicWrite } from "./store.js";
import { userConfigDir } from "./user-config.js";

type Env = Readonly<Record<string, string | undefined>>;

/** Where `larkcode keys set` saves API keys: `keys.json` in the user's LarkCode folder (see `userConfigDir`). */
export function defaultKeysFile(env: Env, platform: NodeJS.Platform = process.platform, home?: string): string {
  return join(userConfigDir(env, platform, home), "keys.json");
}

const KeysFileSchema = z.strictObject({
  version: z.literal(1),
  keys: z.record(EnvVarNameSchema, z.string().min(1)),
});

/** Only the user can read or write the keys file (ignored on Windows, where the profile folder is already private). */
const KEYS_FILE_MODE = 0o600;

/**
 * API keys saved from the command line, so they don't have to be exported in every terminal. Each key is stored under
 * the name of the environment variable it stands in for, in a JSON file only the user can read, outside every project
 * (like `~/.npmrc` or the GitHub CLI's token file). The environment wins when it sets the same variable.
 *
 * Only names that look like credentials (`..._API_KEY`, `..._TOKEN`...) can be saved, so check commands, which run
 * with secret-looking variables removed, never see a saved key.
 */
export class UserKeyStore {
  constructor(readonly path: string) {}

  /**
   * The saved keys, by variable name.
   * @throws LarkCodeError when the file isn't a valid keys file.
   */
  async read(): Promise<Record<string, string>> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return {};
      throw err;
    }
    const parsed = KeysFileSchema.safeParse(safeJson(text));
    if (!parsed.success) {
      // Never echo the contents: they are keys.
      throw new LarkCodeError(t`${this.path} is not a valid keys file. Delete it and save your keys again.`);
    }
    return parsed.data.keys;
  }

  /**
   * Saves `value` as the key for `name`, replacing any saved one.
   * @throws LarkCodeError when `name` isn't a credential-like variable name or `value` is empty.
   */
  async save(name: string, value: string): Promise<void> {
    if (!EnvVarNameSchema.safeParse(name).success || !isSecretEnvName(name)) {
      throw new LarkCodeError(
        t`${name} doesn't look like an API key variable. Use a name with KEY or TOKEN in it, such as MY_API_KEY.`,
      );
    }
    const key = value.trim();
    if (key === "") throw new LarkCodeError(t`No key was given for ${name}.`);
    if (/\s/.test(key)) throw new LarkCodeError(t`That doesn't look like an API key: it has spaces in it.`);
    await this.#write({ ...(await this.read()), [name]: key });
  }

  /** Forgets the saved key for `name`; returns false when there was none. */
  async remove(name: string): Promise<boolean> {
    const keys = await this.read();
    if (!(name in keys)) return false;
    await this.#write(Object.fromEntries(Object.entries(keys).filter(([saved]) => saved !== name)));
    return true;
  }

  async #write(keys: Record<string, string>): Promise<void> {
    const file = { version: 1, keys };
    await atomicWrite(this.path, `${JSON.stringify(file, null, 2)}\n`, { mode: KEYS_FILE_MODE });
  }
}

/** `env` with saved keys filling in the variables it leaves unset or empty. */
export function withSavedKeys(env: Env, saved: Readonly<Record<string, string>>): Env {
  const missing = Object.entries(saved).filter(([name]) => (env[name] ?? "").trim() === "");
  return missing.length === 0 ? env : { ...env, ...Object.fromEntries(missing) };
}

/** `env` plus the keys saved with `larkcode keys` (see `UserKeyStore`), read from the default keys file. */
export async function envWithSavedKeys(env: Env): Promise<Env> {
  return withSavedKeys(env, await new UserKeyStore(defaultKeysFile(env)).read());
}

/** The variable `provider` reads its key from, or undefined when it needs none (Ollama). */
export function providerKeyName(provider: SetupProvider): string | undefined {
  return DEFAULT_API_KEY_ENV[provider];
}

/** Whether `provider` can run with `env`: it needs no key, or its key is set. */
export function hasProviderKey(provider: SetupProvider, env: Env): boolean {
  const name = providerKeyName(provider);
  return name === undefined || (env[name] ?? "").trim() !== "";
}

/** The providers whose API key is set in `env`, in setup order. Ollama needs no key, so it is never detected. */
export function providersWithKeys(env: Env): SetupProvider[] {
  return SetupProviderSchema.options.filter(
    (provider) => providerKeyName(provider) !== undefined && hasProviderKey(provider, env),
  );
}

/**
 * The variable a user means by `nameOrProvider`: a provider (`anthropic`) stands for its default key variable
 * (`ANTHROPIC_API_KEY`), and `github` for the GitHub token (`GITHUB_TOKEN`); anything else is taken as the variable name itself.
 */
export function keyNameFor(nameOrProvider: string): string {
  if (nameOrProvider.toLowerCase() === "github") return GITHUB_TOKEN_ENV;
  const provider = SetupProviderSchema.safeParse(nameOrProvider.toLowerCase());
  return (provider.success && providerKeyName(provider.data)) || nameOrProvider;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON: the schema check that follows reports it.
    return undefined;
  }
}
