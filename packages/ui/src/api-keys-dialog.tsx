import type { ApiKeyStatus, ApiKeysView } from "@larkcode/rpc";
import { type FormEvent, useEffect, useId, useState } from "react";
import { ChatGptConnection } from "./chatgpt-connection.js";
import { DialogBackdrop } from "./dialog-backdrop.js";
import { useSessionContext } from "./session-context.js";

/** Where a key comes from, in words. */
export function keySource(key: ApiKeyStatus): string {
  if (key.saved) {
    if (key.inEnvironment) return "Saved in LarkCode (used instead of the environment's)";
    return key.inKeysFile
      ? "Saved in LarkCode (used instead of the one saved with larkcode keys)"
      : "Saved in LarkCode";
  }
  if (key.inEnvironment) return "From the environment";
  return key.inKeysFile ? "Saved with larkcode keys" : "Not set";
}

/**
 * The API keys the models use. Keys saved here are encrypted with the OS keychain and stay in the app's main
 * process: this dialog sends a key once and only ever learns which names have one.
 */
export function ApiKeysDialog({ onClose }: { onClose: () => void }) {
  const { controls } = useSessionContext();
  const [view, setView] = useState<ApiKeysView | undefined>(undefined);
  const [isSaving, setSaving] = useState(false);
  const [isSigningIn, setSigningIn] = useState(false);
  /** Keys typed but not saved yet, by variable name. */
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [otherKey, setOtherKey] = useState<OtherKey>(NO_OTHER_KEY);
  const hasDrafts = [...Object.values(drafts), otherKey.name, otherKey.value].some((text) => text !== "");
  const titleId = useId();

  // Load once when the dialog opens (`controls` is a new object on every render).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    let isCurrent = true;
    void controls.request("app.listApiKeys", {}).then((loaded) => {
      if (isCurrent && loaded) setView(loaded);
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  const change = async (call: () => Promise<ApiKeysView | undefined>): Promise<boolean> => {
    setSaving(true);
    try {
      const next = await call();
      if (next) setView(next);
      return next !== undefined;
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogBackdrop canDismiss={!isSaving && !isSigningIn && !hasDrafts} onDismiss={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="dialog api-keys">
        <h2 id={titleId}>API keys</h2>
        <ChatGptConnection onSigningIn={setSigningIn} />
        <p className="muted">
          Models read their key from an environment variable. Save a key here to use LarkCode without starting it from a
          terminal. Saved keys are encrypted with your system keychain and never written to the project.
        </p>
        {view === undefined ? (
          <p>Loading…</p>
        ) : (
          <>
            {view.canSave ? null : (
              <p role="alert">
                This system has no keychain LarkCode can use, so keys can't be saved here. Set them in the environment
                you start LarkCode from.
              </p>
            )}
            <ul className="key-list">
              {view.keys.map((key) => (
                <KeyRow
                  key={key.name}
                  status={key}
                  value={drafts[key.name] ?? ""}
                  onChange={(value) => setDrafts((current) => ({ ...current, [key.name]: value }))}
                  canSave={view.canSave}
                  disabled={isSaving}
                  onSave={(value) => change(() => controls.request("app.saveApiKey", { name: key.name, value }))}
                  onRemove={() => void change(() => controls.request("app.removeApiKey", { name: key.name }))}
                />
              ))}
            </ul>
            {view.canSave ? (
              <OtherKeyForm
                otherKey={otherKey}
                onChange={setOtherKey}
                disabled={isSaving}
                onSave={(name, value) => change(() => controls.request("app.saveApiKey", { name, value }))}
              />
            ) : null}
          </>
        )}
        <div className="actions">
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </DialogBackdrop>
  );
}

type KeyRowProps = {
  status: ApiKeyStatus;
  /** The new key as typed so far. */
  value: string;
  onChange: (value: string) => void;
  canSave: boolean;
  disabled: boolean;
  onSave: (value: string) => Promise<boolean>;
  onRemove: () => void;
};

function KeyRow({ status, value, onChange, canSave, disabled, onSave, onRemove }: KeyRowProps) {
  const fieldId = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onSave(value)) onChange("");
  };
  return (
    <li>
      <form onSubmit={(event) => void submit(event)}>
        <label htmlFor={fieldId}>
          <code>{status.name}</code> <span className="muted">{keySource(status)}</span>
        </label>
        {canSave ? (
          <span className="key-actions">
            <input
              id={fieldId}
              className="key-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={status.saved ? "Paste a new key to replace it" : "Paste the key"}
              value={value}
              onChange={(event) => onChange(event.target.value)}
            />
            <button type="submit" disabled={disabled || value.trim() === ""}>
              Save
            </button>
            {status.saved ? (
              <button type="button" disabled={disabled} onClick={onRemove}>
                Remove
              </button>
            ) : null}
          </span>
        ) : null}
      </form>
    </li>
  );
}

/** A key for a variable not in the list, as typed so far. */
type OtherKey = { name: string; value: string };

const NO_OTHER_KEY: OtherKey = { name: "", value: "" };

function OtherKeyForm({
  otherKey,
  onChange,
  disabled,
  onSave,
}: {
  otherKey: OtherKey;
  onChange: (otherKey: OtherKey) => void;
  disabled: boolean;
  onSave: (name: string, value: string) => Promise<boolean>;
}) {
  const { name, value } = otherKey;
  const nameId = useId();
  const valueId = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onSave(name.trim(), value)) onChange(NO_OTHER_KEY);
  };
  return (
    <form className="other-key" onSubmit={(event) => void submit(event)}>
      <h3>Another variable</h3>
      <p className="muted">For a model whose apiKeyEnv names its own variable, such as WORK_ANTHROPIC_KEY.</p>
      <label htmlFor={nameId}>Variable name</label>
      <input
        id={nameId}
        spellCheck={false}
        value={name}
        onChange={(event) => onChange({ name: event.target.value, value })}
      />
      <label htmlFor={valueId}>Key</label>
      <input
        id={valueId}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange({ name, value: event.target.value })}
      />
      <button type="submit" disabled={disabled || name.trim() === "" || value.trim() === ""}>
        Save
      </button>
    </form>
  );
}
