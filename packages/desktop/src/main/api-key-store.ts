import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { hasErrorCode, isSecretEnvName, LarkCodeError } from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { EnvVarNameSchema } from "@larkcode/schema";
import { z } from "zod";

/**
 * Encrypts with the OS keychain: Electron's `safeStorage` in the app (Keychain on macOS, DPAPI on Windows, the
 * Secret Service or KWallet on Linux), a fake in tests.
 */
export interface KeyCipher {
  /** False when the OS has no keychain to encrypt with; nothing can be saved then. */
  isAvailable(): boolean;
  encrypt(plainText: string): Buffer;
  decrypt(encrypted: Buffer): string;
}

/** The parts of Electron's `safeStorage` a {@link KeyCipher} is made from. */
export interface SafeStorage {
  isEncryptionAvailable(): boolean;
  /** Linux only: which keyring encrypts (`gnome_libsecret`, `kwallet6`...), or `basic_text` when none does. */
  getSelectedStorageBackend(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Linux backends that don't protect anything: `basic_text` encrypts with a password hard-coded in Chromium, and
 * `unknown` means the backend isn't chosen yet (before the app is ready).
 */
const UNSAFE_LINUX_BACKENDS = new Set(["basic_text", "unknown"]);

/** The OS keychain as a {@link KeyCipher}; unavailable on Linux when no real keyring is behind it. */
export function safeStorageCipher(safeStorage: SafeStorage, platform: NodeJS.Platform): KeyCipher {
  return {
    isAvailable: () =>
      safeStorage.isEncryptionAvailable() &&
      (platform !== "linux" || !UNSAFE_LINUX_BACKENDS.has(safeStorage.getSelectedStorageBackend())),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  };
}

const ApiKeysFileSchema = z.strictObject({
  version: z.literal(1),
  /** Each key, encrypted with the OS keychain and base64-encoded, by the variable it stands in for. */
  keys: z.record(EnvVarNameSchema, z.base64()),
});
type ApiKeysFile = z.infer<typeof ApiKeysFileSchema>;

/**
 * API keys saved in the desktop app, so it works when started from the dock or Start menu (without a terminal's
 * environment). Each key is stored under the name of the environment variable it replaces, encrypted with the OS
 * keychain, in a file in the app's data folder that only the user can read. Keys are never in LarkCode's state, never
 * logged, and never sent to the page: the page only learns which names have one.
 *
 * Only names that look like credentials (`..._API_KEY`, `..._TOKEN`...) can be saved, so check commands, which run
 * with secret-looking variables removed, can never see a saved key.
 */
export class ApiKeyStore {
  #writes: Promise<unknown> = Promise.resolve();
  #tempCount = 0;

  constructor(
    readonly file: string,
    private readonly cipher: KeyCipher,
    /** Told when the file or a key in it can't be read; the store then acts as if it weren't there. */
    private readonly onInvalid: (problem: string) => void,
  ) {}

  canSave(): boolean {
    return this.cipher.isAvailable();
  }

  /** The names that have a saved key, sorted. */
  async names(): Promise<string[]> {
    return Object.keys((await this.#read()).keys).sort();
  }

  /** The saved keys as environment variables. A key that no longer decrypts is skipped and reported. */
  async env(): Promise<Record<string, string>> {
    const { keys } = await this.#read();
    if (Object.keys(keys).length === 0 || !this.cipher.isAvailable()) return {};
    const env: Record<string, string> = {};
    for (const [name, encrypted] of Object.entries(keys)) {
      try {
        env[name] = this.cipher.decrypt(Buffer.from(encrypted, "base64"));
      } catch {
        // Never include the error: it could carry key material.
        this.onInvalid(t`The saved ${name} can't be decrypted (was the keychain reset?). Save it again.`);
      }
    }
    return env;
  }

  /**
   * Saves `value` as the key for `name`, replacing any saved one.
   * @throws LarkCodeError when the OS has no keychain, or `name` doesn't look like a credential variable.
   */
  async save(name: string, value: string): Promise<void> {
    if (!this.cipher.isAvailable()) {
      throw new LarkCodeError(
        t`This system has no keychain LarkCode can encrypt keys with. Set the key in the environment instead.`,
      );
    }
    if (!isSecretEnvName(name)) {
      throw new LarkCodeError(
        t`${name} doesn't look like an API key variable. Use a name with KEY or TOKEN in it, such as MY_API_KEY.`,
      );
    }
    const encrypted = this.cipher.encrypt(value).toString("base64");
    return this.#update((keys) => ({ ...keys, [name]: encrypted }));
  }

  /** Forgets the saved key for `name`, if there is one. */
  remove(name: string): Promise<void> {
    return this.#update((keys) => Object.fromEntries(Object.entries(keys).filter(([saved]) => saved !== name)));
  }

  async #read(): Promise<ApiKeysFile> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return { version: 1, keys: {} };
      throw err;
    }
    const parsed = ApiKeysFileSchema.safeParse(safeJson(text));
    if (parsed.success) return parsed.data;
    this.onInvalid(t`${this.file} is not a valid API keys file; ignoring it until a key is saved again.`);
    return { version: 1, keys: {} };
  }

  /** Runs one change at a time and writes atomically, readable only by the user. */
  #update(change: (keys: ApiKeysFile["keys"]) => ApiKeysFile["keys"]): Promise<void> {
    const update = this.#writes.then(async () => {
      const file: ApiKeysFile = { version: 1, keys: change((await this.#read()).keys) };
      await mkdir(dirname(this.file), { recursive: true });
      this.#tempCount += 1;
      const temp = `${this.file}.${process.pid}-${this.#tempCount}.tmp`;
      await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(temp, this.file);
    });
    this.#writes = update.catch(() => undefined);
    return update;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON: the schema check that follows reports it.
    return undefined;
  }
}
