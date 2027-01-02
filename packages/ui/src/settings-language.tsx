import { LANGUAGE_NAMES, LANGUAGES, type Language, t } from "@larkcode/i18n";
import type { AppLanguage } from "@larkcode/rpc";
import { LanguageSchema } from "@larkcode/schema";
import { useEffect, useId, useState } from "react";
import { FieldError } from "./form-fields.js";
import { useSessionContext } from "./session-context.js";
import type { SettingsForm } from "./settings-form.js";

type Props = {
  /** The project's conversation language; empty follows LarkCode's. */
  conversation: SettingsForm["language"];
  onConversationChange: (language: SettingsForm["language"]) => void;
};

/**
 * The two languages: LarkCode's own, for every project and used as soon as it is picked, and this project's
 * conversation language, saved with its other settings.
 */
export function LanguageSection({ conversation, onConversationChange }: Props) {
  const { controls } = useSessionContext();
  const [app, setApp] = useState<AppLanguage | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  const attempt = async (step: () => Promise<AppLanguage>) => {
    setProblem(undefined);
    try {
      setApp(await step());
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once, when the dialog opens
  useEffect(() => void attempt(() => controls.callHost("app.language", {})), []);

  return (
    <fieldset>
      <legend>{t`Language`}</legend>
      <div className="settings-grid">
        <LanguageField
          label={t`LarkCode's menus and messages`}
          value={app?.setting ?? ""}
          unset={t`Same as this computer`}
          disabled={app === undefined}
          onChange={(language) =>
            void attempt(() => controls.callHost("app.setLanguage", { setting: language === "" ? null : language }))
          }
        />
        <LanguageField
          label={t`Conversation in this project`}
          value={conversation}
          unset={t`Same as LarkCode`}
          onChange={onConversationChange}
        />
      </div>
      {problem ? <FieldError>{problem}</FieldError> : null}
      <p className="muted">{t`LarkCode's own language applies at once, in every project. The conversation language is what the models answer in, and write the designs, plans, explanations and code comments in. What is already written stays as it is.`}</p>
    </fieldset>
  );
}

type LanguageFieldProps = {
  label: string;
  value: Language | "";
  /** What the empty choice says. */
  unset: string;
  disabled?: boolean;
  onChange: (language: Language | "") => void;
};

function LanguageField({ label, value, unset, disabled, onChange }: LanguageFieldProps) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(LanguageSchema.safeParse(event.target.value).data ?? "")}
      >
        <option value="">{unset}</option>
        {LANGUAGES.map((language) => (
          <option key={language} value={language} lang={language}>
            {LANGUAGE_NAMES[language]}
          </option>
        ))}
      </select>
    </div>
  );
}
