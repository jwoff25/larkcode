import { t } from "@larkcode/i18n";
import type { ChatContextView } from "@larkcode/rpc";
import { useEffect, useId, useRef, useState } from "react";
import { Alert, Close, FileIcon, Folder, Paperclip, Repo } from "../icons.js";
import { useSessionContext } from "../session-context.js";

/** A path with the home folder written as `~`, when it is under the home folder (`/Users/x/...` or `/home/x/...`). */
export function shortPath(path: string): string {
  return path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\]|$)/, "~");
}

/** The last part of a folder's path, for its chip. */
function folderName(path: string): string {
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts.at(-1) ?? path;
}

/**
 * The folders and GitHub repositories attached to the open project's chat, and the calls that change them. Errors
 * are kept here, for the chat box to show in place.
 */
export function useChatContext(projectRoot: string) {
  const { controls } = useSessionContext();
  const [context, setContext] = useState<ChatContextView>({ folders: [], repositories: [] });
  const [error, setError] = useState<string | undefined>(undefined);

  // Loaded again when another project opens in the window (`controls` is a new object on every render).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    let isCurrent = true;
    controls.callHost("app.chatContext", {}).then(
      (loaded) => {
        if (isCurrent) setContext(loaded);
      },
      () => {
        // A host without chat context (or no project yet) shows none.
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [projectRoot]);

  const change = async (call: () => Promise<ChatContextView>): Promise<boolean> => {
    try {
      setContext(await call());
      setError(undefined);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  return {
    context,
    error,
    dismissError: () => setError(undefined),
    attachFolder: () => change(() => controls.callHost("app.attachFolder", {})),
    attachRepository: (repository: string) => change(() => controls.callHost("app.attachRepository", { repository })),
    detach: (entry: string) => change(() => controls.callHost("app.detachContext", { entry })),
  };
}

/** The attach button's menu: files for this message, or a folder or a GitHub repository for the whole chat. */
export function AttachMenu({
  onFiles,
  onFolder,
  onRepository,
}: {
  onFiles: () => void;
  onFolder: () => void;
  onRepository: () => void;
}) {
  const [isOpen, setOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [isOpen]);

  const options = [
    {
      label: t`Files…`,
      description: t`Images or text files for this message. You can also paste or drop them.`,
      icon: <FileIcon size={14} />,
      onChoose: onFiles,
    },
    {
      label: t`Folder…`,
      description: t`A folder on this computer the chat can read, for every message in this project.`,
      icon: <Folder size={14} />,
      onChoose: onFolder,
    },
    {
      label: t`GitHub repository…`,
      description: t`A repository the chat can read for context. Private ones need a GitHub token.`,
      icon: <Repo size={14} />,
      onChoose: onRepository,
    },
  ];

  return (
    <div className="mode-menu attach-menu" ref={root}>
      <button
        type="button"
        className="ghost composer-attach"
        aria-label={t`Attach`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        title={t`Attach files, a folder or a GitHub repository`}
        onClick={() => setOpen(!isOpen)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <Paperclip size={14} />
      </button>
      {isOpen ? (
        <div className="mode-popover" role="menu" id={menuId} aria-label={t`Attach`}>
          {options.map((option) => (
            <button
              key={option.label}
              type="button"
              role="menuitem"
              className="mode-option"
              onClick={() => {
                setOpen(false);
                option.onChoose();
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setOpen(false);
              }}
            >
              <span className="mode-option-icon">{option.icon}</span>
              <span className="mode-option-text">
                <span className="mode-option-label">{option.label}</span>
                <span className="mode-option-description">{option.description}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * What is attached to the chat for context, as chips with a remove button, the form that attaches a GitHub
 * repository, and the last error.
 */
export function ChatContextBar({
  chatContext,
  isAddingRepository,
  onDoneAddingRepository,
}: {
  chatContext: ReturnType<typeof useChatContext>;
  isAddingRepository: boolean;
  onDoneAddingRepository: () => void;
}) {
  const { context, error, dismissError, attachRepository, detach } = chatContext;
  const hasContext = context.folders.length > 0 || context.repositories.length > 0;
  if (!hasContext && !isAddingRepository && !error) return null;
  return (
    <div className="chat-context">
      {hasContext ? (
        <ul className="attachment-list chat-context-list" aria-label={t`Attached for context`}>
          {context.folders.map((folder) => (
            <li key={`folder:${folder}`} className="attachment-chip context-chip" title={shortPath(folder)}>
              <span className="attachment-icon">
                <Folder size={13} />
              </span>
              <span className="attachment-name">{folderName(folder)}</span>
              <button
                type="button"
                className="ghost attachment-remove"
                aria-label={t`Detach the folder ${shortPath(folder)}`}
                onClick={() => void detach(folder)}
              >
                <Close size={12} />
              </button>
            </li>
          ))}
          {context.repositories.map((repository) => (
            <li key={`repo:${repository}`} className="attachment-chip context-chip" title={t`GitHub: ${repository}`}>
              <span className="attachment-icon">
                <Repo size={13} />
              </span>
              <span className="attachment-name">{repository}</span>
              <button
                type="button"
                className="ghost attachment-remove"
                aria-label={t`Detach the repository ${repository}`}
                onClick={() => void detach(repository)}
              >
                <Close size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {isAddingRepository ? (
        <RepositoryForm
          onAttach={async (repository) => {
            if (await attachRepository(repository)) onDoneAddingRepository();
          }}
          onCancel={() => {
            dismissError();
            onDoneAddingRepository();
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="attachment-error">
          <Alert size={12} />
          <span>{error}</span>
          <button type="button" className="ghost" onClick={dismissError}>{t`Dismiss`}</button>
        </p>
      ) : null}
    </div>
  );
}

function RepositoryForm({
  onAttach,
  onCancel,
}: {
  onAttach: (repository: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState("");
  const [isChecking, setChecking] = useState(false);
  const fieldId = useId();
  const submit = async (event: { preventDefault: () => void; stopPropagation: () => void }) => {
    event.preventDefault();
    event.stopPropagation();
    setChecking(true);
    try {
      await onAttach(value.trim());
    } finally {
      setChecking(false);
    }
  };
  return (
    // Not a <form>: it sits inside the chat box's form, and nested forms aren't allowed.
    <fieldset className="repository-form" aria-label={t`Attach a GitHub repository`}>
      <label htmlFor={fieldId}>{t`GitHub repository`}</label>
      <input
        id={fieldId}
        // biome-ignore lint/a11y/noAutofocus: the user just chose to attach a repository, so they type its name next.
        autoFocus
        spellCheck={false}
        placeholder={t`owner/repo, owner/repo@branch or its github.com address`}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void submit(event);
          else if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <button
        type="button"
        className="primary"
        disabled={isChecking || value.trim().length < 3}
        onClick={(event) => void submit(event)}
      >
        {isChecking ? t`Checking…` : t`Attach`}
      </button>
      <button type="button" className="ghost" onClick={onCancel}>{t`Cancel`}</button>
    </fieldset>
  );
}
