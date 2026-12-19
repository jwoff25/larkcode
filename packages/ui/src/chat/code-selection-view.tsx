import { type CodeSelection, describeCodeSelection } from "@larkcode/schema";

const WHERE_SELECTED: Readonly<Record<CodeSelection["view"], string>> = {
  file: "Selected in the file",
  diff: "Selected in the chunk's diff",
  terminal: "Selected in the terminal",
};

import { Close, Code, TerminalIcon } from "../icons.js";

/**
 * The lines of code or terminal output a message asks about, as a chip that opens to show them: in the chat box (with `onRemove`), on a
 * sent message, and on a message waiting to be resumed.
 */
export function CodeSelectionView({ code, onRemove }: { code: CodeSelection; onRemove?: () => void }) {
  const label = describeCodeSelection(code);
  return (
    <div className="code-selection">
      <details>
        <summary title={WHERE_SELECTED[code.view]}>
          {code.view === "terminal" ? <TerminalIcon size={12} /> : <Code size={12} />}
          <span className="code-selection-name">
            {label.charAt(0).toUpperCase()}
            {label.slice(1)}
          </span>
        </summary>
        <pre className="code-selection-text">{code.text}</pre>
      </details>
      {onRemove ? (
        <button
          type="button"
          className="ghost attachment-remove"
          aria-label={`Don't ask about ${label}`}
          onClick={onRemove}
        >
          <Close size={12} />
        </button>
      ) : null}
    </div>
  );
}
