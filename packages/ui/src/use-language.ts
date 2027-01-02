import { currentLanguage, type Language, onLanguageChange } from "@larkcode/i18n";
import { useSyncExternalStore } from "react";

/** The language LarkCode's text is in; the component renders again when the user picks another one. */
export function useLanguage(): Language {
  return useSyncExternalStore(onLanguageChange, currentLanguage);
}
