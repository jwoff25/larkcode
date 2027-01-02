import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Language, languageOfLocale, t } from "@larkcode/i18n";
import { LanguageSchema } from "@larkcode/schema";
import { z } from "zod";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { atomicWrite } from "./store.js";
import { userConfigDir } from "./user-config.js";

type Env = Readonly<Record<string, string | undefined>>;

/** Where LarkCode keeps the user's preferences for every project, which the app and the command line share. */
export function defaultPreferencesFile(env: Env, platform: NodeJS.Platform = process.platform, home?: string): string {
  return join(userConfigDir(env, platform, home), "preferences.json");
}

const PreferencesSchema = z.strictObject({
  version: z.literal(1),
  /** The system language: what LarkCode's own text is shown in. Absent means the computer's language. */
  language: LanguageSchema.optional(),
});
export type Preferences = Omit<z.infer<typeof PreferencesSchema>, "version">;

/** The user's preferences for LarkCode itself, in a JSON file in their LarkCode folder. */
export class PreferenceStore {
  constructor(readonly path: string) {}

  /** @throws LarkCodeError when the file isn't a valid preferences file. */
  async read(): Promise<Preferences> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return {};
      throw err;
    }
    const parsed = PreferencesSchema.safeParse(parseJson(text));
    if (!parsed.success) {
      throw new LarkCodeError(t`${this.path} is not a valid preferences file. Delete it and choose again.`);
    }
    const { version: _version, ...preferences } = parsed.data;
    return preferences;
  }

  /** Saves the system language; undefined follows the computer's again. */
  async saveLanguage(language: Language | undefined): Promise<void> {
    const { language: _old, ...rest } = await this.read();
    const file = { version: 1, ...rest, ...(language === undefined ? {} : { language }) };
    await atomicWrite(this.path, `${JSON.stringify(file, null, 2)}\n`);
  }

  /**
   * The language to start in: the saved one, or the one of the computer's `locale`. A file that can't be read doesn't
   * keep LarkCode from starting; saving a language reports it.
   */
  async startLanguage(locale: string | undefined): Promise<Language> {
    const saved = await this.read().catch((): Preferences => ({}));
    return saved.language ?? languageOfLocale(locale);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
