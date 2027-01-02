import { type Message, msg, t, textOf } from "@larkcode/i18n";
import {
  type CommandApproval,
  DepthSchema,
  ManualTestModeSchema,
  ModeSchema,
  type ProjectSettings,
  QuizModeSchema,
} from "@larkcode/schema";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { DialogBackdrop } from "./dialog-backdrop.js";
import { FieldError, SelectField, TextField } from "./form-fields.js";
import { rich } from "./rich.js";
import { useSessionContext } from "./session-context.js";
import { CommandApprovalSection } from "./settings-commands.js";
import {
  type CheckFields,
  type FieldErrors,
  haveSameModels,
  isSameForm,
  parseSettingsForm,
  type SettingsForm,
  toSettingsForm,
  withModePreset,
} from "./settings-form.js";
import { LanguageSection } from "./settings-language.js";
import { ModelsSection } from "./settings-models.js";
import { TokenUsageSection } from "./settings-usage.js";

const DEPTH_LABELS: Readonly<Record<SettingsForm["depth"], Message>> = {
  teach: msg("Teach: explain each chunk in depth"),
  brief: msg("Brief: short notes on what changed and why"),
};

const MODE_LABELS: Readonly<Record<SettingsForm["quizMode"], Message>> = {
  off: msg("Off"),
  optional: msg("Optional"),
  gated: msg("Required"),
};

const PRESET_LABELS: Readonly<Record<SettingsForm["mode"], Message>> = {
  learn: msg("Learn: deep explanations, a quiz to pass before each next chunk"),
  pro: msg("Pro: short notes and fast approvals"),
  custom: msg("Custom: keep the settings below as they are"),
};

type Props = {
  /** The project's settings when the dialog opened. */
  settings: ProjectSettings;
  onClose: () => void;
};

/**
 * Edits the project's settings in `config.json`, the same ones `larkcode config` changes: the mode, explanation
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
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [everyRoleModel, setEveryRoleModel] = useState("");
  // What the user's edits are compared with. A running step can change `settings` while the dialog is open.
  const [openedOn] = useState(settings);

  // Kept in the user's permissions file, not with the project's settings, so a project can't allow itself anything.
  const [savedApproval, setSavedApproval] = useState<CommandApproval | undefined>(undefined);
  const [approval, setApproval] = useState<CommandApproval | undefined>(undefined);
  const [approvalError, setApprovalError] = useState<string | undefined>(undefined);
  // Read once when the dialog opens (`controls` is a new object on every render).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    controls.callHost("app.commandApproval", {}).then(
      (saved) => {
        setSavedApproval(saved.approval);
        setApproval(saved.approval);
      },
      (err: unknown) => setApprovalError(err instanceof Error ? err.message : String(err)),
    );
  }, []);

  // Move focus into the dialog when it opens, so Escape and Tab work from the start.
  useEffect(() => dialogRef.current?.focus(), []);

  const update = (changes: Partial<SettingsForm>) => setForm((current) => ({ ...current, ...changes }));
  const updateChecks = (changes: Partial<CheckFields>) =>
    setForm((current) => ({ ...current, checks: { ...current.checks, ...changes } }));
  const savedForm = toSettingsForm(openedOn);
  const isEdited = everyRoleModel !== "" || approval !== savedApproval || !isSameForm(form, savedForm);

  // A refused save goes to the first field to fix, which may be scrolled away or folded up under More options.
  useEffect(() => {
    if (Object.keys(errors).length === 0) return;
    const field = dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!field) {
      // A problem with several fields together (the chunk sizes' order) marks none of them.
      dialogRef.current?.querySelector(".field-error")?.scrollIntoView({ block: "center" });
      return;
    }
    const folded = field.closest("details");
    if (folded) folded.open = true;
    field.focus();
  }, [errors]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaveError(undefined);
    const parsed = parseSettingsForm(form);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setSaving(true);
    // Read back through the form like the edits, so what the user left alone compares equal and isn't saved over.
    const base = parseSettingsForm(savedForm);
    try {
      if (approval !== undefined && approval !== savedApproval) {
        await controls.callHost("app.setCommandApproval", { approval });
        setSavedApproval(approval);
      }
      await controls.saveSettings({ settings: parsed.settings, base: base.ok ? base.settings : openedOn });
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") onClose();
  };

  const messages = Object.values(errors);
  const problem =
    messages.length > 1
      ? t`Fix the ${messages.length} marked fields to save.`
      : messages[0]
        ? t`Not saved. ${messages[0]}`
        : saveError;
  return (
    <DialogBackdrop canDismiss={!isSaving && !isEdited} onDismiss={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="dialog settings"
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={closeOnEscape}
      >
        <h2 id={titleId}>{t`Settings`}</h2>
        <p className="muted">{t`Saved for this project only. Changes apply from the next step: the chunk on screen keeps the explanation it has.`}</p>
        <form noValidate onSubmit={(event) => void submit(event)}>
          <LanguageSection conversation={form.language} onConversationChange={(language) => update({ language })} />

          <fieldset>
            <legend>{t`Mode`}</legend>
            <SelectField
              label={t`Preset`}
              value={form.mode}
              options={ModeSchema.options}
              labels={PRESET_LABELS}
              onChange={(value) => {
                const mode = ModeSchema.safeParse(value);
                if (mode.success) setForm((current) => withModePreset(current, mode.data));
              }}
            />
            <p className="muted">{t`Choosing Learn or Pro fills in its explanations, quiz and chunk size below; change any of them after.`}</p>
          </fieldset>

          <fieldset>
            <legend>{t`Explanations`}</legend>
            {DepthSchema.options.map((depth) => (
              <label key={depth} className="radio">
                <input
                  type="radio"
                  name="depth"
                  value={depth}
                  checked={form.depth === depth}
                  onChange={() => update({ depth })}
                />
                {textOf(DEPTH_LABELS[depth])}
              </label>
            ))}
          </fieldset>

          <fieldset>
            <legend>{t`Quizzes and manual tests`}</legend>
            <div className="settings-grid">
              <SelectField
                label={t`Quiz after each chunk`}
                value={form.quizMode}
                options={QuizModeSchema.options}
                labels={MODE_LABELS}
                onChange={(value) => {
                  const quizMode = QuizModeSchema.safeParse(value);
                  if (quizMode.success) update({ quizMode: quizMode.data });
                }}
              />
              <TextField
                label={t`Pass mark (%)`}
                value={form.passPercent}
                inputMode="decimal"
                error={errors.passPercent}
                onChange={(passPercent) => update({ passPercent })}
              />
              <SelectField
                label={t`Manual tests after each chunk`}
                value={form.manualTestMode}
                options={ManualTestModeSchema.options}
                labels={MODE_LABELS}
                onChange={(value) => {
                  const mode = ManualTestModeSchema.safeParse(value);
                  if (mode.success) update({ manualTestMode: mode.data });
                }}
              />
            </div>
            <p className="muted">{t`Required means you pass the quiz, or check off every test, before approving.`}</p>
          </fieldset>

          <fieldset>
            <legend>{t`Chunk size (lines added plus removed)`}</legend>
            <div className="settings-grid">
              <TextField
                label={t`Aim for at least`}
                value={form.targetMin}
                inputMode="numeric"
                error={errors.targetMin}
                onChange={(targetMin) => update({ targetMin })}
              />
              <TextField
                label={t`At most`}
                value={form.targetMax}
                inputMode="numeric"
                error={errors.targetMax}
                onChange={(targetMax) => update({ targetMax })}
              />
              <TextField
                label={t`Boilerplate chunks at most`}
                value={form.boilerplateMax}
                inputMode="numeric"
                error={errors.boilerplateMax}
                onChange={(boilerplateMax) => update({ boilerplateMax })}
              />
            </div>
            {errors.budget ? <FieldError>{errors.budget}</FieldError> : null}
            <p className="muted">{t`The plan is sized when it is written, so a new size suits the next plan best. A much smaller size can make chunks of the current plan fail to fit.`}</p>
          </fieldset>

          <ModelsSection
            models={form.models}
            errors={errors}
            hasUnsavedModels={!haveSameModels(form.models, savedForm.models)}
            onChange={(models) => update({ models })}
            everyRoleModel={everyRoleModel}
            onEveryRoleModelChange={setEveryRoleModel}
          />

          <TokenUsageSection />

          <CommandApprovalSection approval={approval} error={approvalError} onChange={setApproval} />

          <fieldset>
            <legend>{t`Check commands`}</legend>
            <p className="muted">{t`Run in a temporary copy of the project to check the answer key and that every chunk builds. Typed as on a command line, but run without a shell. The planner suggests them with the spec, and a new spec replaces them.`}</p>
            <div className="settings-grid">
              <TextField
                label={t`Setup command`}
                value={form.checks.setup}
                placeholder={t`such as npm install`}
                error={errors["checks.setup"]}
                onChange={(setup) => updateChecks({ setup })}
              />
              <TextField
                label={t`Build command`}
                value={form.checks.build}
                placeholder={t`such as npm run build`}
                error={errors["checks.build"]}
                onChange={(build) => updateChecks({ build })}
              />
              <TextField
                label={t`Test command`}
                value={form.checks.test}
                placeholder={t`such as npm test`}
                error={errors["checks.test"]}
                onChange={(test) => updateChecks({ test })}
              />
              <TextField
                label={t`Time limit per command (seconds)`}
                value={form.checks.timeoutSeconds}
                inputMode="decimal"
                placeholder="600"
                error={errors["checks.timeoutSeconds"]}
                onChange={(timeoutSeconds) => updateChecks({ timeoutSeconds })}
              />
              <TextField
                label={t`Preview command`}
                value={form.checks.previewCommand}
                placeholder={t`such as npx vite --port {port} --strictPort`}
                error={errors["checks.previewCommand"]}
                onChange={(previewCommand) => updateChecks({ previewCommand })}
              />
              <TextField
                label={t`Preview page`}
                value={form.checks.previewUrl}
                placeholder={t`index.html, or http://localhost:{port}/`}
                error={errors["checks.previewUrl"]}
                onChange={(previewUrl) => updateChecks({ previewUrl })}
              />
              <TextField
                label={t`Pictures command`}
                value={form.checks.pictures}
                placeholder={t`such as cargo run --example pictures`}
                error={errors["checks.pictures"]}
                onChange={(pictures) => updateChecks({ pictures })}
              />
            </div>
          </fieldset>

          <fieldset>
            <legend>{t`Design review`}</legend>
            <p className="muted">{t`After each chunk that changes a web UI, LarkCode opens the preview page, screenshots it at desktop and phone widths, checks contrast, tap targets and the design system, and has the planner model review the screenshots. What they find goes back to the chunker once before you see the chunk. The planner model must read images for the screenshot review. With this off, LarkCode still measures each page against the design's mocks, which calls no model but the chunker to fix what differs. For a program with a window of its own, the pictures command draws each screen as a PNG file in the folder LARKCODE_PICTURES names, and the planner model compares those with the mocks.`}</p>
            <label className="radio">
              <input
                type="checkbox"
                checked={form.designReview}
                onChange={(event) => update({ designReview: event.target.checked })}
              />
              {t`Screenshot and review UI chunks`}
            </label>
          </fieldset>

          <fieldset>
            <legend>{t`Writing chunks`}</legend>
            <p className="muted">{t`A model that can use tools works on a chunk step by step: it reads the code it needs, makes its changes on a copy, and builds and tests them until they pass. Any other model writes the chunk in one answer. The logic review then has the planner model look for bugs and missed requirements, and the chunker fixes what it finds before you see the chunk. It costs one more model call for each chunk.`}</p>
            <label className="radio">
              <input
                type="checkbox"
                checked={form.chunkLoop}
                onChange={(event) => update({ chunkLoop: event.target.checked })}
              />
              {t`Let models that can work step by step`}
            </label>
            <label className="radio">
              <input
                type="checkbox"
                checked={form.chunkReview}
                onChange={(event) => update({ chunkReview: event.target.checked })}
              />
              {t`Review each chunk's logic`}
            </label>
          </fieldset>

          <fieldset>
            <legend>{t`Skills`}</legend>
            <p className="muted">{t`The models that design and write code follow your AGENTS.md and CLAUDE.md files, and use your own skills from .claude/skills, with these built-in ones after them.`}</p>
            <label className="radio">
              <input
                type="checkbox"
                checked={form.builtinSkills}
                onChange={(event) => update({ builtinSkills: event.target.checked })}
              />
              {t`Use LarkCode's built-in skills (testing, debugging, security, API design, simplifying, docs and UI)`}
            </label>
          </fieldset>

          <div className="actions dialog-footer">
            {problem !== undefined ? (
              <p role="alert" className="error-text footer-note">
                {problem}
              </p>
            ) : state.busy !== undefined ? (
              <p className="muted footer-note">{rich`LarkCode is still working (${state.busy}). You can save now; that step keeps the settings it started with.`}</p>
            ) : null}
            <button type="button" onClick={onClose}>{t`Cancel`}</button>
            <button type="submit" className="primary" disabled={isSaving}>
              {isSaving ? t`Saving…` : t`Save`}
            </button>
          </div>
        </form>
      </div>
    </DialogBackdrop>
  );
}
