import { DepthSchema, ManualTestModeSchema, ModeSchema, type ProjectSettings, QuizModeSchema } from "@larkcode/schema";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { FieldError, SelectField, TextField } from "./form-fields.js";
import { useSessionContext } from "./session-context.js";
import {
  type CheckFields,
  type FieldErrors,
  haveSameModels,
  parseSettingsForm,
  type SettingsForm,
  toSettingsForm,
  withModePreset,
} from "./settings-form.js";
import { ModelsSection } from "./settings-models.js";
import { TokenUsageSection } from "./settings-usage.js";

const DEPTH_LABELS: Readonly<Record<SettingsForm["depth"], string>> = {
  teach: "Teach: explain each chunk in depth",
  brief: "Brief: short notes on what changed and why",
};

const MODE_LABELS: Readonly<Record<SettingsForm["quizMode"], string>> = {
  off: "Off",
  optional: "Optional",
  gated: "Required",
};

const PRESET_LABELS: Readonly<Record<SettingsForm["mode"], string>> = {
  learn: "Learn: deep explanations, a quiz to pass before each next chunk",
  pro: "Pro: short notes and fast approvals",
  custom: "Custom: keep the settings below as they are",
};

type Props = {
  /** The project's settings when the dialog opened. */
  settings: ProjectSettings;
  onClose: () => void;
};

/**
 * Edits the project's settings in `.harness/config.json`, the same ones `larkcode config` changes: the mode, explanation
 * depth, quiz and manual test modes, chunk size, the model for each role and the check commands. The fields are
 * checked before saving, and the main process checks them again.
 */
export function SettingsDialog({ settings, onClose }: Props) {
  const { state, controls } = useSessionContext();
  const [form, setForm] = useState<SettingsForm>(() => toSettingsForm(settings));
  const [errors, setErrors] = useState<FieldErrors>({});
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [isSaving, setSaving] = useState(false);
  // Another step (planning, a chunk, a chat reply) is running. Saving waits for it, but closing never does: the dialog
  // can open at any time, so it must always be possible to leave it.
  const otherStep = isSaving ? undefined : state.busy;

  // Move focus into the dialog when it opens, so Escape and Tab work from the start.
  useEffect(() => dialogRef.current?.focus(), []);

  const update = (changes: Partial<SettingsForm>) => setForm((current) => ({ ...current, ...changes }));
  const updateChecks = (changes: Partial<CheckFields>) =>
    setForm((current) => ({ ...current, checks: { ...current.checks, ...changes } }));
  const savedForm = toSettingsForm(settings);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseSettingsForm(form);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setSaving(true);
    const saved = await controls.run("Saving the settings", "session.saveSettings", { settings: parsed.settings });
    setSaving(false);
    if (saved) onClose();
  };

  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") onClose();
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
            <legend>Mode</legend>
            <SelectField
              label="Preset"
              value={form.mode}
              options={ModeSchema.options}
              labels={PRESET_LABELS}
              onChange={(value) => {
                const mode = ModeSchema.safeParse(value);
                if (mode.success) setForm((current) => withModePreset(current, mode.data));
              }}
            />
            <p className="muted">
              Choosing Learn or Pro fills in its explanations, quiz and chunk size below; change any of them after.
            </p>
          </fieldset>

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

          <ModelsSection
            models={form.models}
            errors={errors}
            hasUnsavedModels={!haveSameModels(form.models, savedForm.models)}
            onChange={(models) => update({ models })}
          />

          <TokenUsageSection />

          <fieldset>
            <legend>Check commands</legend>
            <p className="muted">
              Run in a temporary copy of the project to check the answer key and that every chunk builds. Typed as on a
              command line, but run without a shell. The planner suggests them with the spec, and a new spec replaces
              them.
            </p>
            <div className="settings-grid">
              <TextField
                label="Setup command"
                value={form.checks.setup}
                placeholder="such as npm install"
                error={errors["checks.setup"]}
                onChange={(setup) => updateChecks({ setup })}
              />
              <TextField
                label="Build command"
                value={form.checks.build}
                placeholder="such as npm run build"
                error={errors["checks.build"]}
                onChange={(build) => updateChecks({ build })}
              />
              <TextField
                label="Test command"
                value={form.checks.test}
                placeholder="such as npm test"
                error={errors["checks.test"]}
                onChange={(test) => updateChecks({ test })}
              />
              <TextField
                label="Time limit per command (seconds)"
                value={form.checks.timeoutSeconds}
                inputMode="decimal"
                placeholder="600"
                error={errors["checks.timeoutSeconds"]}
                onChange={(timeoutSeconds) => updateChecks({ timeoutSeconds })}
              />
              <TextField
                label="Preview command"
                value={form.checks.previewCommand}
                placeholder="such as npx vite --port {port} --strictPort"
                error={errors["checks.previewCommand"]}
                onChange={(previewCommand) => updateChecks({ previewCommand })}
              />
              <TextField
                label="Preview page"
                value={form.checks.previewUrl}
                placeholder="index.html, or http://localhost:{port}/"
                error={errors["checks.previewUrl"]}
                onChange={(previewUrl) => updateChecks({ previewUrl })}
              />
            </div>
          </fieldset>

          <fieldset>
            <legend>Design review</legend>
            <p className="muted">
              After each chunk that changes a web UI, LarkCode opens the preview page, screenshots it at desktop and
              phone widths, checks contrast, tap targets and the design system, and has the planner model review the
              screenshots. What they find goes back to the chunker once before you see the chunk. The planner model must
              read images for the screenshot review.
            </p>
            <label className="radio">
              <input
                type="checkbox"
                checked={form.designReview}
                onChange={(event) => update({ designReview: event.target.checked })}
              />
              Screenshot and review UI chunks
            </label>
          </fieldset>

          <fieldset>
            <legend>Skills</legend>
            <p className="muted">
              The models that design and write code follow your AGENTS.md and CLAUDE.md files, and use your own skills
              from .claude/skills, with these built-in ones after them.
            </p>
            <label className="radio">
              <input
                type="checkbox"
                checked={form.builtinSkills}
                onChange={(event) => update({ builtinSkills: event.target.checked })}
              />
              Use LarkCode's built-in skills (testing, debugging, security, API design, simplifying, docs and UI)
            </label>
          </fieldset>

          {errorCount > 0 ? (
            <p role="alert" className="error-text">
              {errorCount === 1
                ? "Fix the field marked below to save."
                : `Fix the ${errorCount} fields marked to save.`}
            </p>
          ) : null}
          <div className="actions dialog-footer">
            {otherStep !== undefined ? (
              <p className="muted footer-note">
                LarkCode is still working ({otherStep}). Save once that finishes, or after you cancel it.
              </p>
            ) : null}
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={state.busy !== undefined}>
              {isSaving ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
