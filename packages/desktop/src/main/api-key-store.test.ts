import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LarkCodeError } from "@larkcode/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyStore, type KeyCipher, safeStorageCipher } from "./api-key-store.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-keys-"));
  dirs.push(dir);
  return join(dir, "nested", "api-keys.json");
}

/** Reverses the text: enough to show the file never holds the key as written. */
function fakeCipher(available = true): KeyCipher {
  return {
    isAvailable: () => available,
    encrypt: (text) => Buffer.from([...text].reverse().join(""), "utf8"),
    decrypt: (data) => {
      const text = data.toString("utf8");
      if (text.startsWith("!")) throw new Error(`cannot decrypt ${text}`);
      return [...text].reverse().join("");
    },
  };
}

describe("ApiKeyStore", () => {
  it("saves keys encrypted, lists only their names and hands them back as environment variables", async () => {
    const file = await tempFile();
    const store = new ApiKeyStore(file, fakeCipher(), vi.fn());

    await store.save("OPENAI_API_KEY", "sk-open");
    await store.save("ANTHROPIC_API_KEY", "sk-ant-123");

    expect(await store.names()).toEqual(["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);
    expect(await store.env()).toEqual({ ANTHROPIC_API_KEY: "sk-ant-123", OPENAI_API_KEY: "sk-open" });
    const text = await readFile(file, "utf8");
    expect(text).not.toContain("sk-ant-123");
    expect(text).not.toContain("sk-open");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("replaces and removes keys", async () => {
    const store = new ApiKeyStore(await tempFile(), fakeCipher(), vi.fn());
    await store.save("OPENAI_API_KEY", "old");
    await store.save("OPENAI_API_KEY", "new");
    expect(await store.env()).toEqual({ OPENAI_API_KEY: "new" });

    await store.remove("OPENAI_API_KEY");
    await store.remove("NOT_SAVED_KEY");
    expect(await store.names()).toEqual([]);
  });

  it("keeps every save when several run at once", async () => {
    const store = new ApiKeyStore(await tempFile(), fakeCipher(), vi.fn());
    await Promise.all(["A_KEY", "B_KEY", "C_KEY"].map((name) => store.save(name, name.toLowerCase())));
    expect(await store.names()).toEqual(["A_KEY", "B_KEY", "C_KEY"]);
  });

  it("refuses names that don't look like credentials, so check commands can't see them", async () => {
    const store = new ApiKeyStore(await tempFile(), fakeCipher(), vi.fn());
    await expect(store.save("PATH", "x")).rejects.toThrow(LarkCodeError);
    await expect(store.save("PATH", "x")).rejects.toThrow("doesn't look like an API key variable");
  });

  it("refuses to save without a keychain and reads nothing back", async () => {
    const store = new ApiKeyStore(await tempFile(), fakeCipher(false), vi.fn());
    expect(store.canSave()).toBe(false);
    await expect(store.save("OPENAI_API_KEY", "x")).rejects.toThrow("no keychain");
    expect(await store.env()).toEqual({});
  });

  it("skips a key that no longer decrypts, without revealing it", async () => {
    const file = await tempFile();
    const onInvalid = vi.fn();
    const store = new ApiKeyStore(file, fakeCipher(), onInvalid);
    await store.save("GOOD_KEY", "fine");
    const saved = JSON.parse(await readFile(file, "utf8"));
    saved.keys.BAD_KEY = Buffer.from("!secret-bytes").toString("base64");
    await writeFile(file, JSON.stringify(saved));

    expect(await store.env()).toEqual({ GOOD_KEY: "fine" });
    expect(onInvalid).toHaveBeenCalledWith(expect.stringContaining("BAD_KEY can't be decrypted"));
    expect(String(onInvalid.mock.calls)).not.toContain("secret-bytes");
  });

  it("treats a damaged file as empty and reports it", async () => {
    const file = await tempFile();
    const onInvalid = vi.fn();
    const store = new ApiKeyStore(file, fakeCipher(), onInvalid);
    await store.save("A_KEY", "a");
    await writeFile(file, "{ not json");

    expect(await store.names()).toEqual([]);
    expect(onInvalid).toHaveBeenCalledWith(expect.stringContaining("not a valid API keys file"));
    await store.save("B_KEY", "b");
    expect(await store.names()).toEqual(["B_KEY"]);
  });
});

describe("safeStorageCipher", () => {
  function safeStorage(backend: string, available = true) {
    return {
      isEncryptionAvailable: () => available,
      getSelectedStorageBackend: vi.fn(() => backend),
      encryptString: (text: string) => Buffer.from(`enc:${text}`, "utf8"),
      decryptString: (data: Buffer) => data.toString("utf8").replace(/^enc:/, ""),
    };
  }

  it("uses the keychain on macOS and Windows without asking for a Linux backend", () => {
    for (const platform of ["darwin", "win32"] as const) {
      const storage = safeStorage("unknown");
      const cipher = safeStorageCipher(storage, platform);

      expect(cipher.isAvailable()).toBe(true);
      expect(cipher.decrypt(cipher.encrypt("sk-1"))).toBe("sk-1");
      expect(storage.getSelectedStorageBackend).not.toHaveBeenCalled();
    }
  });

  it("uses a real Linux keyring, but not the hard-coded password fallback or an unchosen backend", () => {
    expect(safeStorageCipher(safeStorage("gnome_libsecret"), "linux").isAvailable()).toBe(true);
    expect(safeStorageCipher(safeStorage("kwallet6"), "linux").isAvailable()).toBe(true);
    expect(safeStorageCipher(safeStorage("basic_text"), "linux").isAvailable()).toBe(false);
    expect(safeStorageCipher(safeStorage("unknown"), "linux").isAvailable()).toBe(false);
  });

  it("is unavailable wherever the OS says encryption is", () => {
    expect(safeStorageCipher(safeStorage("gnome_libsecret", false), "linux").isAvailable()).toBe(false);
    expect(safeStorageCipher(safeStorage("unknown", false), "darwin").isAvailable()).toBe(false);
  });
});
