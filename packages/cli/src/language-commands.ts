import { parseArgs } from "node:util";
import { defaultPreferencesFile, LarkCodeError, PreferenceStore } from "@larkcode/core";
import { envLocale, LANGUAGE_NAMES, LANGUAGES, languageOfLocale, setLanguage, t } from "@larkcode/i18n";
import { LanguageSchema } from "@larkcode/schema";
import type { Io } from "./io.js";

/** The word that goes back to following the computer's language. */
const AUTO = "auto";

/** Shows LarkCode's text in the language the user chose, in the app or here, or else in the terminal's. */
export async function useSavedLanguage(io: Io): Promise<void> {
  setLanguage(await preferences(io).startLanguage(envLocale(io.env)));
}

/**
 * `larkcode language` shows the system language, the one LarkCode's own text is in; `larkcode language <en|ja|auto>`
 * changes it, for the desktop app too.
 */
export async function languageCommand(args: string[], io: Io): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [choice, ...extra] = positionals;
  const choices = [...LANGUAGES, AUTO].join(", ");
  if (extra.length > 0) throw new LarkCodeError(t`language takes one of ${choices}`);
  const store = preferences(io);
  const computers = languageOfLocale(envLocale(io.env));
  if (choice === undefined) {
    const { language } = await store.read();
    io.out(
      language === undefined
        ? t`Language: ${LANGUAGE_NAMES[computers]} (this computer's)`
        : t`Language: ${LANGUAGE_NAMES[language]}`,
    );
    io.out(t`Change it with "larkcode language <${[...LANGUAGES, AUTO].join("|")}>".`);
    io.out(
      t`A project's models answer and write in the same language, unless you set another with "larkcode config set language <${LANGUAGES.join("|")}>".`,
    );
    return 0;
  }
  const language = choice === AUTO ? undefined : LanguageSchema.safeParse(choice).data;
  if (choice !== AUTO && language === undefined) {
    throw new LarkCodeError(t`language takes one of ${choices}, not ${JSON.stringify(choice)}`);
  }
  await store.saveLanguage(language);
  setLanguage(language ?? computers);
  io.out(t`LarkCode now speaks ${LANGUAGE_NAMES[language ?? computers]}.`);
  return 0;
}

function preferences(io: Io): PreferenceStore {
  return new PreferenceStore(defaultPreferencesFile(io.env, process.platform, io.home));
}
