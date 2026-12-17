import { type CodeSelection, describeCodeSelection } from "@larkcode/schema";
import { Close, Code } from "../icons.js";

/**
 * The lines of code a message asks about, as a chip that opens to show them: in the chat box (with `onRemove`), on a
 * sent message, and on a message waiting to be resumed.
 */
export function CodeSelectionView({ code, onRemove }: { code: CodeSelection; onRemove?: () => void }) {
  const label = describeCodeSelection(code);
  return (
    <div className="code-selection">
      <details>
        <summary title={code.view === "diff" ? "Selected in the chunk's diff" : "Selected in the file"}>
          <Code size={12} />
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
