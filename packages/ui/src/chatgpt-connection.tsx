import { t } from "@larkcode/i18n";
import type { ChatGptStatusView } from "@larkcode/rpc";
import type { ProjectSettings } from "@larkcode/schema";
import { useEffect, useId, useState } from "react";
import { rich } from "./rich.js";
import { useSessionContext } from "./session-context.js";

/** Where the user sees and limits what apps use of their ChatGPT plan. */
export const MANAGE_USAGE_URL = "https://chatgpt.com/settings/usage";

function ManageUsageLink() {
  return <a href={MANAGE_USAGE_URL} target="_blank" rel="noreferrer">{t`Manage usage`}</a>;
}

/**
 * Signs in to the ChatGPT account whose plan runs `chatgpt` models. The sign-in happens in the user's browser and
 * its tokens stay in the app's main process: this only learns whose account it is. `onSigningIn` hears when it starts
 * and stops waiting for the browser, since closing the dialog then would cancel the sign-in.
 */
export function ChatGptConnection({ onSigningIn }: { onSigningIn: (isSigningIn: boolean) => void }) {
  const { controls } = useSessionContext();
  const [status, setStatus] = useState<ChatGptStatusView | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<"signingIn" | "signingOut" | undefined>(undefined);
  const titleId = useId();

  /** Runs `call`, showing why it failed in place. */
  const attempt = async (call: () => Promise<void>): Promise<void> => {
    setError(undefined);
    setNotice(undefined);
    try {
      await call();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(undefined);
    }
  };

  // Read once when the dialog opens, and stop waiting for the browser when it closes (`controls` changes every render).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    void attempt(async () => setStatus(await controls.callHost("app.chatGptStatus", {})));
    return () => void controls.callHost("app.cancelChatGptSignIn", {}).catch(() => undefined);
  }, []);

  const signIn = (useNewAccount: boolean) => {
    setBusy("signingIn");
    onSigningIn(true);
    return attempt(async () => {
      setStatus(await controls.callHost("app.signInToChatGpt", { useNewAccount }));
      setNotice(
        t`You're using your ChatGPT plan. Models you run on it count toward its limits. To use it in a project, ` +
          t`choose the ChatGPT plan provider in Settings.`,
      );
    }).finally(() => onSigningIn(false));
  };
  const signOut = () => {
    setBusy("signingOut");
    return attempt(async () => {
      const { isConfirmed } = await controls.callHost("app.signOutOfChatGpt", {});
      setStatus(await controls.callHost("app.chatGptStatus", {}));
      if (!isConfirmed) {
        setNotice(
          t`Signed out here, but ChatGPT couldn't be told. To be sure, disconnect LarkCode in ChatGPT under Settings › ` +
            t`Security and login.`,
        );
      }
    });
  };

  return (
    <section aria-labelledby={titleId} className="chatgpt-connection">
      <h3 id={titleId}>{t`ChatGPT plan`}</h3>
      <p className="muted">{t`Run OpenAI's models on your ChatGPT Plus or Pro plan, the one Codex uses, instead of an API key.`}</p>
      {status?.isSignedIn ? (
        <p>
          <strong>{rich`Signed in${status.email ? t` as ${status.email}` : ""}.`}</strong> <ManageUsageLink />
        </p>
      ) : null}
      {busy === "signingIn" ? <p role="status">{t`Finish signing in to ChatGPT in your browser…`}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className="key-actions">
        {busy === "signingIn" ? (
          <button
            type="button"
            onClick={() => void controls.callHost("app.cancelChatGptSignIn", {})}
          >{t`Cancel sign-in`}</button>
        ) : status?.isSignedIn ? (
          <button type="button" disabled={busy !== undefined} onClick={() => void signOut()}>{t`Sign out`}</button>
        ) : (
          <button
            type="button"
            disabled={status === undefined}
            onClick={() => void signIn(false)}
          >{rich`Continue with ChatGPT${status?.email ? t` as ${status.email}` : ""}`}</button>
        )}
        {status?.email && busy === undefined ? (
          <button
            type="button"
            className="link-button"
            onClick={() => void signIn(true)}
          >{t`Use a different account`}</button>
        ) : null}
      </div>
    </section>
  );
}

/** Under the chat box, when any role runs on the ChatGPT plan: says so, with where to see and limit its use. */
export function ChatGptPlanNote({ settings }: { settings: ProjectSettings }) {
  if (!Object.values(settings.models).some((model) => model?.provider === "chatgpt")) return null;
  return (
    <p className="chatgpt-plan-note muted">
      {t`Using ChatGPT plan ·`} <ManageUsageLink />
    </p>
  );
}
