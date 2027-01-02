import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { useTempDirs } from "./test-utils.js";
import { PreferenceStore } from "./user-preferences.js";

const tempDir = useTempDirs();
const newStore = async () => new PreferenceStore(join(await tempDir(), "larkcode", "preferences.json"));

describe("PreferenceStore", () => {
  it("saves the system language, and forgets it again", async () => {
    const store = await newStore();
    expect(await store.read()).toEqual({});

    await store.saveLanguage("ja");
    expect(await store.read()).toEqual({ language: "ja" });
    expect(JSON.parse(await readFile(store.path, "utf8"))).toEqual({ version: 1, language: "ja" });

    await store.saveLanguage(undefined);
    expect(await store.read()).toEqual({});
  });

  it("starts in the saved language, or else the computer's", async () => {
    const store = await newStore();
    expect(await store.startLanguage("ja-JP")).toBe("ja");
    await store.saveLanguage("en");
    expect(await store.startLanguage("ja-JP")).toBe("en");
  });

  it("says when the file is broken, but still starts", async () => {
    const store = new PreferenceStore(join(await tempDir(), "preferences.json"));
    await writeFile(store.path, '{"version": 1, "language": "xx"}');
    await expect(store.read()).rejects.toThrow("is not a valid preferences file");
    await expect(store.saveLanguage("ja")).rejects.toThrow("is not a valid preferences file");
    expect(await store.startLanguage("ja")).toBe("ja");
  });
});
