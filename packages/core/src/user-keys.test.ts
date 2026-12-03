import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LarkCodeError } from "./errors.js";
import { useTempDirs } from "./test-utils.js";
import { userConfigDir } from "./user-config.js";
import {
  defaultKeysFile,
  envWithSavedKeys,
  hasProviderKey,
  keyNameFor,
  providersWithKeys,
  UserKeyStore,
  withSavedKeys,
} from "./user-keys.js";

const tempDir = useTempDirs();

async function storeInTemp(): Promise<UserKeyStore> {
  return new UserKeyStore(join(await tempDir(), "larkcode", "keys.json"));
}

describe("userConfigDir", () => {
  it("is LARKCODE_CONFIG_DIR, else the platform's config folder", () => {
    expect(userConfigDir({}, "darwin", "/Users/u")).toBe(join("/Users/u", ".config", "larkcode"));
    expect(userConfigDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/home/u")).toBe(join("/x", "larkcode"));
    expect(userConfigDir({ APPDATA: "C:\\A" }, "win32", "C:\\U")).toBe(join("C:\\A", "LarkCode"));
    expect(userConfigDir({ LARKCODE_CONFIG_DIR: "/c" }, "win32", "C:\\U")).toBe("/c");
  });
});

describe("defaultKeysFile", () => {
  it("sits next to the trusted endpoints, outside every project", () => {
    expect(defaultKeysFile({ LARKCODE_CONFIG_DIR: "/c" })).toBe(join("/c", "keys.json"));
  });
});

describe("UserKeyStore", () => {
  it("reads nothing before a key is saved", async () => {
    expect(await (await storeInTemp()).read()).toEqual({});
  });

  it("saves, replaces and removes keys", async () => {
    const store = await storeInTemp();
    await store.save("ANTHROPIC_API_KEY", "  sk-ant-1\n");
    await store.save("OPENAI_API_KEY", "sk-2");
    await store.save("ANTHROPIC_API_KEY", "sk-ant-3");
    expect(await store.read()).toEqual({ ANTHROPIC_API_KEY: "sk-ant-3", OPENAI_API_KEY: "sk-2" });

    expect(await store.remove("OPENAI_API_KEY")).toBe(true);
    expect(await store.remove("OPENAI_API_KEY")).toBe(false);
    expect(await store.read()).toEqual({ ANTHROPIC_API_KEY: "sk-ant-3" });
  });

  it.skipIf(process.platform === "win32")("writes a file only the user can read", async () => {
    const store = await storeInTemp();
    await store.save("ANTHROPIC_API_KEY", "sk-ant-1");
    expect((await stat(store.path)).mode & 0o777).toBe(0o600);
  });

  it("refuses names that don't look like credentials, so check commands can't see them", async () => {
    const store = await storeInTemp();
    await expect(store.save("PATH", "/evil")).rejects.toThrow(/doesn't look like an API key variable/);
    await expect(store.save("not a name", "x")).rejects.toThrow(LarkCodeError);
    await expect(store.read()).resolves.toEqual({});
  });

  it("refuses an empty key or one with spaces", async () => {
    const store = await storeInTemp();
    await expect(store.save("ANTHROPIC_API_KEY", "   ")).rejects.toThrow(/No key was given/);
    await expect(store.save("ANTHROPIC_API_KEY", "sk ant")).rejects.toThrow(/has spaces/);
  });

  it("reports a broken file without showing what is in it", async () => {
    const store = await storeInTemp();
    await store.save("ANTHROPIC_API_KEY", "sk-ant-1");
    await writeFile(store.path, '{"version":1,"keys":{"ANTHROPIC_API_KEY":"sk-secret",');
    const error = await store.read().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(LarkCodeError);
    expect(String(error)).toMatch(/is not a valid keys file/);
    expect(String(error)).not.toMatch(/sk-secret/);
    expect(await readFile(store.path, "utf8")).toMatch(/sk-secret/);
  });
});

describe("withSavedKeys", () => {
  it("fills in only the variables the environment leaves unset or empty", () => {
    const env = { ANTHROPIC_API_KEY: "from-env", OPENAI_API_KEY: " ", PATH: "/bin" };
    const saved = { ANTHROPIC_API_KEY: "saved-1", OPENAI_API_KEY: "saved-2", GOOGLE_GENERATIVE_AI_API_KEY: "saved-3" };
    expect(withSavedKeys(env, saved)).toEqual({
      ANTHROPIC_API_KEY: "from-env",
      OPENAI_API_KEY: "saved-2",
      GOOGLE_GENERATIVE_AI_API_KEY: "saved-3",
      PATH: "/bin",
    });
  });

  it("returns the environment itself when nothing is saved", () => {
    const env = { PATH: "/bin" };
    expect(withSavedKeys(env, {})).toBe(env);
  });
});

describe("envWithSavedKeys", () => {
  it("reads the keys file in the user's config folder", async () => {
    const dir = await tempDir();
    await new UserKeyStore(join(dir, "keys.json")).save("OPENAI_API_KEY", "sk-saved");
    expect(await envWithSavedKeys({ LARKCODE_CONFIG_DIR: dir })).toEqual({
      LARKCODE_CONFIG_DIR: dir,
      OPENAI_API_KEY: "sk-saved",
    });
  });
});

describe("providersWithKeys", () => {
  it("lists the providers whose key is set, never Ollama", () => {
    expect(providersWithKeys({})).toEqual([]);
    expect(
      providersWithKeys({ GOOGLE_GENERATIVE_AI_API_KEY: "g", ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "" }),
    ).toEqual(["anthropic", "google"]);
  });

  it("treats Ollama as always ready, since it needs no key", () => {
    expect(hasProviderKey("ollama", {})).toBe(true);
    expect(hasProviderKey("openai", {})).toBe(false);
  });
});

describe("keyNameFor", () => {
  it("turns a provider into its key variable and keeps other names", () => {
    expect(keyNameFor("anthropic")).toBe("ANTHROPIC_API_KEY");
    expect(keyNameFor("Google")).toBe("GOOGLE_GENERATIVE_AI_API_KEY");
    expect(keyNameFor("ollama")).toBe("ollama");
    expect(keyNameFor("MY_API_KEY")).toBe("MY_API_KEY");
  });
});
