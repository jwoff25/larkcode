import {
  DepthSchema,
  ManualTestModeSchema,
  type ProjectSettings,
  ProviderKindSchema,
  QuizModeSchema,
  type Role,
  RoleSchema,
} from "@stepwise/schema";
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useSessionContext } from "./session-context.js";
import {
  type FieldErrors,
  isProviderChoice,
  type ModelFields,
  parseSettingsForm,
  type SettingsForm,
  toSettingsForm,
} from "./settings-form.js";

const DEPTH_LABELS: Readonly<Record<SettingsForm["depth"], string>> = {
  teach: "Teach: explain each chunk in depth",
  brief: "Brief: short notes on what changed and why",
};

const MODE_LABELS: Readonly<Record<SettingsForm["quizMode"], string>> = {
  off: "Off",
  optional: "Optional",
  gated: "Required",
};

const ROLE_HINTS: Readonly<Record<Role, string>> = {
  planner: "Writes the spec, the hidden answer key and the plan. Use your strongest model.",
  chunker: "Writes each chunk's code.",
  explainer: "Explains each chunk and suggests manual tests.",
  reconciler: "Reviews your own edits.",
  quizmaster: "Writes and grades quizzes.",
};

const PROVIDER_LABELS: Readonly<Record<ModelFields["provider"], string>> = {
  "": "Not set",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  ollama: "Ollama (local)",
  "openai-compatible": "OpenAI-compatible",
};

type Props = {
  /** The project's settings when the dialog opened. */
  settings: ProjectSettings;
  onClose: () => void;
};

/**
 * Edits the project's settings in `.harness/config.json`: explanation depth, quiz and manual test modes, chunk size
 * and the model for each role. The fields are checked before saving, and the main process checks them again.
 */
export function SettingsDialog({ settings, onClose }: Props) {
  const { state, controls } = useSessionContext();
  const [form, setForm] = useState<SettingsForm>(() => toSettingsForm(settings));
  const [errors, setErrors] = useState<FieldErrors>({});
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const isBusy = state.busy !== undefined;

  // Move focus into the dialog when it opens, so Escape and Tab work from the start.
  useEffect(() => dialogRef.current?.focus(), []);

  const update = (changes: Partial<SettingsForm>) => setForm((current) => ({ ...current, ...changes }));
  const updateModel = (role: Role, changes: Partial<ModelFields>) =>
    setForm((current) => ({
      ...current,
      models: { ...current.models, [role]: { ...current.models[role], ...changes } },
    }));
  const copyModelToEveryRole = (role: Role) =>
    setForm((current) => {
      const fields = current.models[role];
      return {
        ...current,
        models: { planner: fields, chunker: fields, explainer: fields, reconciler: fields, quizmaster: fields },
      };
    });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseSettingsForm(form);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    if (await controls.run("Saving the settings", "session.saveSettings", { settings: parsed.settings })) onClose();
  };

  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !isBusy) onClose();
  };

  const errorCount = Object.keys(errors).length;
  return (
    <div className="dialog-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="dialog settings"
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={closeOnEscape}
      >
        <h2 id={titleId}>Settings</h2>
        <p className="muted">
          Saved to this project's .harness/config.json. Changes apply from the next step: the chunk on screen keeps the
          explanation it has.
        </p>
        <form noValidate onSubmit={(event) => void submit(event)}>
          <fieldset>
            <legend>Explanations</legend>
            {DepthSchema.options.map((depth) => (
              <label key={depth} className="radio">
                <input
                  type="radio"
                  name="depth"
                  value={depth}
                  checked={form.depth === depth}
                  onChange={() => update({ depth })}
                />
                {DEPTH_LABELS[depth]}
              </label>
            ))}
          </fieldset>

          <fieldset>
            <legend>Quizzes and manual tests</legend>
            <div className="settings-grid">
              <SelectField
                label="Quiz after each chunk"
                value={form.quizMode}
                options={QuizModeSchema.options}
                labels={MODE_LABELS}
                onChange={(value) => {
                  const quizMode = QuizModeSchema.safeParse(value);
                  if (quizMode.success) update({ quizMode: quizMode.data });
                }}
              />
              <TextField
                label="Pass mark (%)"
                value={form.passPercent}
                inputMode="decimal"
                error={errors.passPercent}
                onChange={(passPercent) => update({ passPercent })}
              />
              <SelectField
                label="Manual tests after each chunk"
                value={form.manualTestMode}
                options={ManualTestModeSchema.options}
                labels={MODE_LABELS}
                onChange={(value) => {
                  const mode = ManualTestModeSchema.safeParse(value);
                  if (mode.success) update({ manualTestMode: mode.data });
                }}
              />
            </div>
            <p className="muted">Required means you pass the quiz, or check off every test, before approving.</p>
          </fieldset>

          <fieldset>
            <legend>Chunk size (lines added plus removed)</legend>
            <div className="settings-grid">
              <TextField
                label="Aim for at least"
                value={form.targetMin}
                inputMode="numeric"
                error={errors.targetMin}
                onChange={(targetMin) => update({ targetMin })}
              />
              <TextField
                label="At most"
                value={form.targetMax}
                inputMode="numeric"
                error={errors.targetMax}
                onChange={(targetMax) => update({ targetMax })}
              />
              <TextField
                label="Boilerplate chunks at most"
                value={form.boilerplateMax}
                inputMode="numeric"
                error={errors.boilerplateMax}
                onChange={(boilerplateMax) => update({ boilerplateMax })}
              />
            </div>
            {errors.budget ? <FieldError>{errors.budget}</FieldError> : null}
            <p className="muted">
              The plan is sized when it is written, so a new size suits the next plan best. A much smaller size can make
              chunks of the current plan fail to fit.
            </p>
          </fieldset>

          <fieldset>
            <legend>Models</legend>
            <p className="muted">
              API keys are set in API keys…, never here. A custom base URL asks for your OK before it receives a key.
            </p>
            {RoleSchema.options.map((role) => (
              <ModelRow
                key={role}
                role={role}
                fields={form.models[role]}
                errors={errors}
                onChange={(changes) => updateModel(role, changes)}
                onUseForEveryRole={() => copyModelToEveryRole(role)}
              />
            ))}
          </fieldset>

          {errorCount > 0 ? (
            <p role="alert" className="error-text">
              {errorCount === 1
                ? "Fix the field marked below to save."
                : `Fix the ${errorCount} fields marked to save.`}
            </p>
          ) : null}
          <div className="actions">
            <button type="button" onClick={onClose} disabled={isBusy}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={isBusy}>
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

type ModelRowProps = {
  role: Role;
  fields: ModelFields;
  errors: FieldErrors;
  onChange: (changes: Partial<ModelFields>) => void;
  onUseForEveryRole: () => void;
};

function ModelRow({ role, fields, errors, onChange, onUseForEveryRole }: ModelRowProps) {
  const key = `models.${role}`;
  const isSet = fields.provider !== "";
  return (
    <section className="model-row" aria-label={`${role} model`}>
      <h3>
        {role} <span className="muted">{ROLE_HINTS[role]}</span>
      </h3>
      <div className="settings-grid">
        <SelectField
          label="Provider"
          value={fields.provider}
          options={["", ...ProviderKindSchema.options]}
          labels={PROVIDER_LABELS}
          onChange={(value) => {
            if (isProviderChoice(value)) onChange({ provider: value });
          }}
        />
        <TextField
          label="Model name"
          value={fields.model}
          disabled={!isSet}
          placeholder="such as claude-sonnet-4-5"
          error={errors[`${key}.model`]}
          onChange={(model) => onChange({ model })}
        />
        <TextField
          label="Base URL"
          value={fields.baseUrl}
          disabled={!isSet}
          placeholder={fields.provider === "openai-compatible" ? "required" : "optional"}
          error={errors[`${key}.baseUrl`]}
          onChange={(baseUrl) => onChange({ baseUrl })}
        />
      </div>
      {isSet ? (
        <details>
          <summary>More options</summary>
          <div className="settings-grid">
            <TextField
              label="API key variable"
              value={fields.apiKeyEnv}
              placeholder="provider's default"
              error={errors[`${key}.apiKeyEnv`]}
              onChange={(apiKeyEnv) => onChange({ apiKeyEnv })}
            />
            <TextField
              label="Context window (tokens)"
              value={fields.maxContext}
              inputMode="numeric"
              placeholder="provider's default"
              error={errors[`${key}.maxContext`]}
              onChange={(maxContext) => onChange({ maxContext })}
            />
            <TextField
              label="Output limit (tokens)"
              value={fields.maxOutputTokens}
              inputMode="numeric"
              placeholder="provider's default"
              error={errors[`${key}.maxOutputTokens`]}
              onChange={(maxOutputTokens) => onChange({ maxOutputTokens })}
            />
          </div>
        </details>
      ) : null}
      <button type="button" className="link-button" onClick={onUseForEveryRole}>
        Use this model for every role
      </button>
    </section>
  );
}

type TextFieldProps = {
  label: string;
  value: string;
  error?: string | undefined;
  disabled?: boolean;
  placeholder?: string;
  inputMode?: "numeric" | "decimal";
  onChange: (value: string) => void;
};

function TextField({ label, value, error, disabled, placeholder, inputMode, onChange }: TextFieldProps) {
  const id = useId();
  const errorId = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        inputMode={inputMode}
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}

type SelectFieldProps<T extends string> = {
  label: string;
  value: T;
  options: readonly T[];
  labels: Readonly<Record<T, string>>;
  onChange: (value: string) => void;
};

function SelectField<T extends string>({ label, value, options, labels, onChange }: SelectFieldProps<T>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option} value={option}>
            {labels[option]}
          </option>
        ))}
      </select>
    </div>
  );
}

function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <span id={id} className="field-error">
      {children}
    </span>
  );
}
