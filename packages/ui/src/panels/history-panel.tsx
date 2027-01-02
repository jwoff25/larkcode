import { formatLocale, t } from "@larkcode/i18n";
import type { ChunkCommitView } from "@larkcode/rpc";
import { useEffect, useRef, useState } from "react";
import { useHarness, useSessionContext } from "../session-context.js";

/** What a Revert button is about to undo: a whole chunk commit, or one of its files. */
interface RevertTarget {
  sha: string;
  file?: string;
}

const STATUS_LETTERS: Readonly<Record<ChunkCommitView["files"][number]["status"], string>> = {
  added: "A",
  modified: "M",
  deleted: "D",
};

/**
 * Every approved chunk's commit on the project's branch, newest first, with the files each changed. A chunk, or one
 * file of it, can be reverted with a new commit; the Revert button asks once more before it does. It reads the history
 * afresh after every action, and on Refresh for commits made outside the app.
 */
export function HistoryPanel() {
  const { harness, isBusy } = useHarness();
  const { controls } = useSessionContext();
  const read = useRef(controls.read);
  read.current = controls.read;
  const [commits, setCommits] = useState<ChunkCommitView[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [reloads, setReloads] = useState(0);
  const [confirming, setConfirming] = useState<RevertTarget | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new view (after any action) or Refresh re-reads the history.
  useEffect(() => {
    let isCurrent = true;
    read.current("session.chunkCommits", {}).then(
      (listed) => {
        if (!isCurrent) return;
        setCommits(listed);
        setError(undefined);
      },
      (err: unknown) => {
        if (isCurrent) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [harness, reloads]);

  const revert = (commit: ChunkCommitView, target: RevertTarget) => {
    setConfirming(undefined);
    const label = t`Revert “${commit.title}”${target.file ? t` in ${target.file}` : ""}`;
    void controls.run(label, "session.revertCommit", {
      sha: target.sha,
      ...(target.file ? { files: [target.file] } : {}),
    });
  };

  return (
    <div className="panel history">
      <div className="history-toolbar">
        <h2>{t`History`}</h2>
        <button type="button" className="ghost" onClick={() => setReloads((n) => n + 1)}>{t`Refresh`}</button>
      </div>
      <p className="muted">{t`Each approved chunk is a commit on your branch. Reverting adds a new commit that undoes it, so nothing is lost.`}</p>
      {error ? <p className="error">{error}</p> : null}
      {commits === undefined && !error ? <p className="muted">{t`Reading the history...`}</p> : null}
      {commits?.length === 0 ? (
        <p className="muted">{t`No chunks committed yet: approve a chunk to see it here.`}</p>
      ) : null}
      <ol className="history-list">
        {commits?.map((commit) => (
          <li key={commit.sha} className="history-commit">
            <div className="history-commit-head">
              <div>
                <strong>{commit.title}</strong>{" "}
                {commit.reverted === "none" ? null : (
                  <span className="badge">{commit.reverted === "all" ? t`reverted` : t`partly reverted`}</span>
                )}
                <div className="muted history-meta">
                  <code>{commit.sha.slice(0, 7)}</code> · {new Date(commit.date).toLocaleString(formatLocale())}
                </div>
              </div>
              <RevertButton
                label={t`Revert chunk`}
                name={t`Revert “${commit.title}”`}
                disabled={isBusy || commit.reverted === "all"}
                isConfirming={confirming?.sha === commit.sha && confirming.file === undefined}
                onAsk={() => setConfirming({ sha: commit.sha })}
                onCancel={() => setConfirming(undefined)}
                onConfirm={() => revert(commit, { sha: commit.sha })}
              />
            </div>
            <ul className="history-files">
              {commit.files.map((file) => (
                <li key={file.path} className={file.reverted ? "history-file reverted" : "history-file"}>
                  <span className="history-status" title={file.status}>
                    {STATUS_LETTERS[file.status]}
                  </span>
                  <span className="history-path">{file.path}</span>
                  <RevertButton
                    label={t`Revert`}
                    name={t`Revert ${file.path} in “${commit.title}”`}
                    disabled={isBusy || file.reverted}
                    isConfirming={confirming?.sha === commit.sha && confirming.file === file.path}
                    onAsk={() => setConfirming({ sha: commit.sha, file: file.path })}
                    onCancel={() => setConfirming(undefined)}
                    onConfirm={() => revert(commit, { sha: commit.sha, file: file.path })}
                  />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  );
}

type RevertButtonProps = {
  label: string;
  /** The accessible name of the first button, saying what it reverts. */
  name: string;
  disabled: boolean;
  isConfirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
};

/** A Revert button that turns into Confirm and Cancel, so one stray click never makes a commit. */
function RevertButton({ label, name, disabled, isConfirming, onAsk, onCancel, onConfirm }: RevertButtonProps) {
  if (!isConfirming) {
    return (
      <button type="button" className="ghost" aria-label={name} disabled={disabled} onClick={onAsk}>
        {label}
      </button>
    );
  }
  return (
    <span className="history-confirm">
      <button type="button" className="primary" disabled={disabled} onClick={onConfirm}>{t`Confirm revert`}</button>
      <button type="button" className="ghost" onClick={onCancel}>{t`Cancel`}</button>
    </span>
  );
}
