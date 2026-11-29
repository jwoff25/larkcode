import { useSessionContext } from "./session-context.js";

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
        <ul className="notices" aria-label="What happened">
          {state.notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      ) : null}
      {state.error ? (
        <div role="alert" className="error">
          <span>{state.error}</span>
          <button type="button" onClick={controls.dismissError}>
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  );
}
