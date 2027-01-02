import type { PreferenceStore } from "@larkcode/core";
import { currentLanguage, type Language, languageOfLocale, setLanguage } from "@larkcode/i18n";
import type { AppLanguage } from "@larkcode/rpc";

/** The system language: what the app's windows, menus and messages are in. One for the whole app. */
export interface AppLanguageSetting {
  /** Reads the saved language and uses it. Call before any window or menu is made. */
  start(): Promise<void>;
  view(): AppLanguage;
  /** Saves the language and uses it at once; null follows the computer's. */
  choose(setting: Language | null): Promise<AppLanguage>;
}

export interface AppLanguageOptions {
  /** Shared with the command line, so `larkcode` speaks the same language. */
  preferences: PreferenceStore;
  /** The computer's locale, such as `ja-JP`. */
  locale: () => string | undefined;
  /** Called after the language or the setting changed, to draw again what the page doesn't: menus, and every window. */
  onChange: (language: AppLanguage) => void;
}

export function createAppLanguage({ preferences, locale, onChange }: AppLanguageOptions): AppLanguageSetting {
  let setting: Language | null = null;
  const view = (): AppLanguage => ({ setting, language: currentLanguage() });
  return {
    async start() {
      // An unreadable file must not keep the app from opening; choosing a language reports it.
      setting = (await preferences.read().catch(() => ({ language: undefined }))).language ?? null;
      setLanguage(setting ?? languageOfLocale(locale()));
    },
    view,
    async choose(chosen) {
      await preferences.saveLanguage(chosen ?? undefined);
      setting = chosen;
      setLanguage(chosen ?? languageOfLocale(locale()));
      onChange(view());
      return view();
    },
  };
}
