/** The languages LarkCode can show its own text in, and ask the models to write in. */
export const LANGUAGES = ["en", "ja"] as const;
export type Language = (typeof LANGUAGES)[number];

/** Each language's name in that language, so a reader finds theirs whatever the app is showing. */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = { en: "English", ja: "日本語" };

/**
 * The language for a locale such as `ja-JP`, `ja_JP.UTF-8` or `en-GB`: English for any LarkCode has no translation
 * of, and for none at all.
 */
export function languageOfLocale(locale: string | undefined): Language {
  const code = locale?.toLowerCase().split(/[-_.@]/)[0];
  return LANGUAGES.find((language) => language === code) ?? "en";
}

/** The locale a terminal's environment asks for messages in, by the usual order of precedence. */
export function envLocale(env: Readonly<Record<string, string | undefined>>): string | undefined {
  return env.LC_ALL || env.LC_MESSAGES || env.LANG || undefined;
}
