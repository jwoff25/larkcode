import { JAPANESE } from "./ja.js";
import type { Language } from "./language.js";

/** Translations by English text, where `{0}`, `{1}`... stand for the values put into it, in the English order. */
export type Catalogue = Readonly<Record<string, string>>;

const CATALOGUES: Readonly<Record<Language, Catalogue | undefined>> = { en: undefined, ja: JAPANESE };

/**
 * The language of this process's own text. One per process on purpose: every window of the app, and a whole CLI run,
 * speaks the one language its user chose.
 */
let current: Language = "en";

const listeners = new Set<() => void>();

/** Sets the language that `t` and `textOf` translate into. */
export function setLanguage(language: Language): void {
  if (language === current) return;
  current = language;
  for (const listener of listeners) listener();
}

/** Calls `listener` whenever the language changes; returns how to stop. */
export function onLanguageChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The language LarkCode's own text is shown in. */
export function currentLanguage(): Language {
  return current;
}

/** What can be put into a translated text. */
export type TextValue = string | number | undefined;

/** Turns a template such as `Chunk ${i} of ${n}` into text. */
export type TextTag = (strings: TemplateStringsArray, ...values: TextValue[]) => string;

/**
 * Text LarkCode shows, in the user's language: t`Approved **${title}**.` Each text needs an entry in every catalogue
 * (`{0}` where the first value goes); a test fails for one that is missing.
 */
export const t: TextTag = (strings, ...values) => translator(current)(strings, ...values);

/** Like `t`, into `language`: for what is written in the project's conversation language, such as a plan's headings. */
export function translator(language: Language): TextTag {
  return (strings, ...values) =>
    translatedParts(strings, language)
      .map((part) => (typeof part === "string" ? part : String(values[part])))
      .join("");
}

/** A text named where it can't be translated yet, such as in a constant. An object, so it can't be shown as it is. */
export interface Message {
  readonly message: string;
}

/** Marks a constant's text for translation; `textOf` translates it when it is shown. */
export function msg(message: string): Message {
  return { message };
}

/** `message` in `language`, by default the user's. */
export function textOf(message: Message, language: Language = current): string {
  return CATALOGUES[language]?.[message.message] ?? message.message;
}

/**
 * A template's translation as the pieces to put together: text, and the index of the value that goes between. Falls
 * back to the English, so a missing translation is readable.
 */
export function translatedParts(strings: readonly string[], language: Language = current): (string | number)[] {
  const translation = CATALOGUES[language]?.[messageKey(strings)];
  if (translation === undefined) return strings.flatMap((part, i) => (i === 0 ? [part] : [i - 1, part]));
  return translation.split(/\{(\d+)\}/).map((part, i) => (i % 2 === 0 ? part : Number(part)));
}

/** The catalogue key of a template: its text with `{0}`, `{1}`... where its values go. */
export function messageKey(strings: readonly string[]): string {
  return strings.map((part, i) => (i === 0 ? part : `{${i - 1}}${part}`)).join("");
}

/** The locale to format dates and numbers in: the user's own, unless it is of another language than the text. */
export function formatLocale(): string | undefined {
  return current === "en" ? undefined : current;
}
