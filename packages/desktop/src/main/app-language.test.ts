import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PreferenceStore } from "@larkcode/core";
import { currentLanguage, setLanguage } from "@larkcode/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppLanguage } from "./app-language.js";

let folder: string;
let file: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "larkcode-language-"));
  file = join(folder, "preferences.json");
});
afterEach(async () => {
  setLanguage("en");
  await rm(folder, { recursive: true, force: true });
});

function appLanguage(locale: string | undefined, onChange = vi.fn()) {
  return createAppLanguage({ preferences: new PreferenceStore(file), locale: () => locale, onChange });
}

describe("createAppLanguage", () => {
  it("follows the computer's language until one is chosen", async () => {
    const language = appLanguage("ja-JP");
    await language.start();

    expect(language.view()).toEqual({ setting: null, language: "ja" });
    expect(currentLanguage()).toBe("ja");
  });

  it("uses a chosen language at once, says so, and keeps it for the next start", async () => {
    const onChange = vi.fn();
    const language = appLanguage("en-US", onChange);
    await language.start();
    await language.choose("ja");

    expect(onChange).toHaveBeenCalledExactlyOnceWith({ setting: "ja", language: "ja" });

    setLanguage("en");
    const next = appLanguage("en-US");
    await next.start();
    expect(next.view()).toEqual({ setting: "ja", language: "ja" });
  });

  it("goes back to the computer's language", async () => {
    const language = appLanguage("ja");
    await language.start();
    await language.choose("en");
    expect(await language.choose(null)).toEqual({ setting: null, language: "ja" });
  });

  it("still starts when the preferences can't be read", async () => {
    await writeFile(file, "not json");
    const language = appLanguage("ja-JP");
    await language.start();

    expect(language.view().language).toBe("ja");
  });
});
