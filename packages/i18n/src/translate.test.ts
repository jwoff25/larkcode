import { afterEach, describe, expect, it, vi } from "vitest";
import { envLocale, languageOfLocale } from "./language.js";
import { currentLanguage, messageKey, msg, onLanguageChange, setLanguage, t, textOf, translator } from "./translate.js";

afterEach(() => setLanguage("en"));

describe("t", () => {
  it("puts the values into the English text", () => {
    expect(t`line ${3} is invalid${""}: ${"bad"}`).toBe("line 3 is invalid: bad");
  });

  it("translates into the language set, where the values may come in another order", () => {
    setLanguage("ja");
    expect(t`Revert ${"a.ts"} in “${"Add login"}”`).toBe("「Add login」の a.ts を取り消す");
  });

  it("leaves out what Japanese doesn't say, such as a plural's ending", () => {
    setLanguage("ja");
    expect(t`${2} minute${"s"} ago`).toBe("2 分前");
  });

  it("never reads a value as a placeholder", () => {
    setLanguage("ja");
    expect(t`Revert ${"{1}"} in “${"x"}”`).toBe("「x」の {1} を取り消す");
  });

  it("shows the English of a text with no translation", () => {
    setLanguage("ja");
    const unknown = "never translated";
    expect(textOf(msg(unknown))).toBe(unknown);
  });
});

describe("translator", () => {
  it("writes in its own language, whatever the app's is", () => {
    const say = translator("ja");
    expect(say`## Background`).toBe("## 背景");
    expect(t`## Background`).toBe("## Background");
  });
});

describe("textOf", () => {
  it("translates a constant when it is shown, not when it is written", () => {
    const label = msg("Settings");
    expect(textOf(label)).toBe("Settings");
    setLanguage("ja");
    expect(textOf(label)).toBe("設定");
    expect(textOf(label, "en")).toBe("Settings");
  });
});

describe("setLanguage", () => {
  it("tells listeners about a change, and only about a change", () => {
    const listener = vi.fn();
    const stop = onLanguageChange(listener);
    setLanguage("ja");
    setLanguage("ja");
    expect(listener).toHaveBeenCalledOnce();
    stop();
    setLanguage("en");
    expect(listener).toHaveBeenCalledOnce();
    expect(currentLanguage()).toBe("en");
  });
});

it("names a text by its words with numbered places for the values", () => {
  expect(messageKey(["Chunk ", " of ", ""])).toBe("Chunk {0} of {1}");
});

describe("languageOfLocale", () => {
  it.each([
    ["ja-JP", "ja"],
    ["ja_JP.UTF-8", "ja"],
    ["ja", "ja"],
    ["en-GB", "en"],
    ["fr-FR", "en"],
    ["C", "en"],
    [undefined, "en"],
  ])("speaks %s as %s", (locale, language) => {
    expect(languageOfLocale(locale)).toBe(language);
  });
});

describe("envLocale", () => {
  it("prefers LC_ALL, then LC_MESSAGES, then LANG", () => {
    expect(envLocale({ LC_ALL: "ja_JP.UTF-8", LANG: "en_US.UTF-8" })).toBe("ja_JP.UTF-8");
    expect(envLocale({ LC_MESSAGES: "ja_JP.UTF-8", LANG: "en_US.UTF-8" })).toBe("ja_JP.UTF-8");
    expect(envLocale({ LANG: "ja_JP.UTF-8" })).toBe("ja_JP.UTF-8");
  });
});
