import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { GitHubStatusView } from "@larkcode/rpc";
import type { GitHubWriteAccess } from "@larkcode/schema";
import { type FormEvent, useEffect, useId, useState } from "react";
import { DialogBackdrop } from "./dialog-backdrop.js";
import { rich } from "./rich.js";
import { useSessionContext } from "./session-context.js";

/** Where GitHub makes a fine-grained personal access token. */
export const NEW_TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";

/** The choices for writing to GitHub, as the dialog lists them. */
export const WRITE_ACCESS_OPTIONS: ReadonlyArray<{ access: GitHubWriteAccess; label: Message; description: Message }> =
  [
    { access: "off", label: msg("Off"), description: msg("The chat only reads from GitHub.") },
    {
      access: "ask",
      label: msg("Ask each time"),
      description: msg(
        "The chat may write files to a branch, open pull requests and issues, and comment. You approve each write in the chat.",
      ),
    },
    {
      access: "allow",
      label: msg("Allow without asking"),
      description: msg("The chat writes when you ask it to, without a question each time."),
    },
  ];

/** Where the token comes from, in words. */
export function tokenSourceText(status: GitHubStatusView): string {
  switch (status.tokenSource) {
    case "app":
      return t`Saved in LarkCode, encrypted with your system keychain.`;
    case "environment":
      return t`From the GITHUB_TOKEN (or GH_TOKEN) environment variable.`;
    case "keysFile":
      return t`Saved with larkcode keys set github.`;
    default:
      return t`No token yet. Public repositories can still be read, with GitHub's lower limits.`;
  }
}

/**
 * Connects GitHub with a personal access token (not an official GitHub app: the token is the user's own, so GitHub's
 * token settings decide which repositories LarkCode can reach), and sets whether the chat may write. The token is
 * sent once and stays in the app's main process, encrypted with the OS keychain.
 */
export function GitHubDialog({ onClose }: { onClose: () => void }) {
  const { controls } = useSessionContext();
  const [status, setStatus] = useState<GitHubStatusView | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [isSaving, setSaving] = useState(false);
  const [token, setToken] = useState("");
  const titleId = useId();
  const tokenId = useId();

  const change = async (call: () => Promise<GitHubStatusView>): Promise<boolean> => {
    setSaving(true);
    try {
      setStatus(await call());
      setError(undefined);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Checked once when the dialog opens (`controls` is a new object on every render).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    void change(() => controls.callHost("app.githubStatus", {}));
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (await change(() => controls.callHost("app.saveGitHubToken", { value: token }))) setToken("");
  };

  return (
    <DialogBackdrop canDismiss={!isSaving && token === ""} onDismiss={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="dialog github-dialog">
        <h2 id={titleId}>{t`GitHub`}</h2>
        <p className="muted">{t`Connect GitHub with a personal access token so the chat can read your repositories for context and, if you allow it, write to them. The token is yours: GitHub's settings for it decide which repositories LarkCode can reach and what it may do there.`}</p>
        {error ? <p role="alert">{error}</p> : null}
        {status === undefined ? (
          <p>{error ? "" : t`Checking…`}</p>
        ) : (
          <>
            <section aria-label={t`Connection`} className="github-connection">
              <p>
                {status.login ? (
                  <>
                    <strong>{rich`Connected as ${status.login}.`}</strong>{" "}
                  </>
                ) : null}
                <span className="muted">{tokenSourceText(status)}</span>
              </p>
              {status.scopes && status.scopes.length > 0 ? (
                <p className="muted">{rich`Classic token scopes: ${status.scopes.join(", ")}`}</p>
              ) : null}
              {status.error ? <p role="alert">{status.error}</p> : null}
              {status.canSave ? (
                <form className="key-actions" onSubmit={(event) => void save(event)}>
                  <label htmlFor={tokenId} className="visually-hidden">{t`Personal access token`}</label>
                  <input
                    id={tokenId}
                    className="key-input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      status.tokenSource === "app" ? t`Paste a new token to replace it` : t`Paste your token`
                    }
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                  />
                  <button type="submit" disabled={isSaving || token.trim() === ""}>{t`Save`}</button>
                  {status.tokenSource === "app" ? (
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => void change(() => controls.callHost("app.removeGitHubToken", {}))}
                    >{t`Remove`}</button>
                  ) : null}
                </form>
              ) : (
                <p role="alert">{t`This system has no keychain LarkCode can use, so the token can't be saved here. Set GITHUB_TOKEN in the environment you start LarkCode from, or run larkcode keys set github.`}</p>
              )}
            </section>
            <details className="github-howto" open={status.tokenSource === "none"}>
              <summary>{t`How to make a token`}</summary>
              <ol>
                <li>{rich`On GitHub, open ${<a href={NEW_TOKEN_URL} target="_blank" rel="noreferrer">{t`Settings › Developer settings › Fine-grained tokens › Generate new token`}</a>}.`}</li>
                <li>{t`Name it LarkCode and choose when it expires.`}</li>
                <li>{rich`Under <strong>Repository access</strong>, pick <em>Only select repositories</em> and choose the ones LarkCode may use (or <em>All repositories</em>).`}</li>
                <li>{rich`Under <strong>Permissions › Repository permissions</strong>, set <em>Contents</em>, <em>Issues</em> and <em>Pull requests</em> to <em>Read-only</em> for reading. To let the chat write, set them to <em>Read and write</em> instead.`}</li>
                <li>{rich`Choose <strong>Generate token</strong>, copy it (it starts with <code>github_pat_</code>) and paste it above. GitHub shows it only once.`}</li>
              </ol>
              <p className="muted">{rich`A classic token works too (scope <code>repo</code> for private repositories), but it reaches every repository you can, so a fine-grained one is safer.`}</p>
            </details>
            <fieldset className="github-write">
              <legend>{t`Writing to GitHub`}</legend>
              {WRITE_ACCESS_OPTIONS.map((option) => (
                <label key={option.access} className="radio-row">
                  <input
                    type="radio"
                    name="github-write"
                    value={option.access}
                    checked={status.writeAccess === option.access}
                    disabled={isSaving}
                    onChange={() =>
                      void change(() => controls.callHost("app.setGitHubWriteAccess", { access: option.access }))
                    }
                  />
                  <span>
                    <strong>{textOf(option.label)}</strong> <span className="muted">{textOf(option.description)}</span>
                  </span>
                </label>
              ))}
              <p className="muted">{t`LarkCode can never do more than the token allows. Attach repositories to a chat from its attach button; the chat reads those without asking, and asks before reading any other.`}</p>
            </fieldset>
          </>
        )}
        <div className="actions">
          <button type="button" className="primary" onClick={onClose}>{t`Done`}</button>
        </div>
      </div>
    </DialogBackdrop>
  );
}
