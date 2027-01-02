import { t } from "@larkcode/i18n";
import { useSessionContext } from "./session-context.js";

/**
 * What a quiet action did (saving the layout or settings), in a small card over the panels. The chat shows
 * everything else, including errors.
 */
export function Toast() {
  const { state, controls } = useSessionContext();
  if (state.busy || state.notices.length === 0) return null;
  return (
    <div className="toast" role="status">
      <ul aria-label={t`What happened`}>
        {state.notices.map((notice) => (
          <li key={notice}>{notice}</li>
        ))}
      </ul>
      <button type="button" className="ghost" onClick={controls.dismissNotices} aria-label={t`Dismiss`}>
        ×
      </button>
    </div>
  );
}

/** What is running and its latest step, what the last action did, and any error. */
export function StatusBar() {
  const { state, controls } = useSessionContext();
  const latest = state.progress.at(-1);
  return (
    <div className="status-bar">
      {state.busy ? (
        <p role="status" className="busy">
          {state.busy}…{latest ? ` ${latest}` : ""}
        </p>
      ) : null}
      {!state.busy && state.notices.length > 0 ? (
        <ul className="notices" aria-label={t`What happened`}>
          {state.notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      ) : null}
      {state.error ? (
        <div role="alert" className="error">
          <span>{state.error}</span>
          <button type="button" onClick={controls.dismissError}>{t`Dismiss`}</button>
        </div>
      ) : null}
    </div>
  );
}
