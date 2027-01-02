import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { CommandApproval } from "@larkcode/schema";

const APPROVAL_OPTIONS: ReadonlyArray<{ approval: CommandApproval; label: Message; description: Message }> = [
  {
    approval: "ask",
    label: msg("Ask"),
    description: msg("Only the simplest commands that read, such as ls, cat and grep, run without asking."),
  },
  {
    approval: "read-only",
    label: msg("Run commands that only read"),
    description: msg(
      "Such as sed -n, git log, git diff, find and rg, in the project and the folders attached to the chat. Anything that could change something still asks.",
    ),
  },
  {
    approval: "all",
    label: msg("Run every command (dangerous)"),
    description: msg(
      "Commands that delete files, install packages or reach the internet run without asking too, anywhere on this computer. LarkCode saves a checkpoint of the project first, which can't bring back files outside it or files git ignores.",
    ),
  },
];

type Props = {
  /** The chosen setting; undefined until it is read. */
  approval: CommandApproval | undefined;
  /** Why it couldn't be read. */
  error: string | undefined;
  onChange: (approval: CommandApproval) => void;
};

/** Which commands the chat runs without asking, in the Settings dialog. */
export function CommandApprovalSection({ approval, error, onChange }: Props) {
  return (
    <fieldset>
      <legend>{t`Commands the chat runs`}</legend>
      {error ? <p role="alert">{error}</p> : null}
      {APPROVAL_OPTIONS.map((option) => (
        <label key={option.approval} className="radio-row">
          <input
            type="radio"
            name="command-approval"
            value={option.approval}
            checked={approval === option.approval}
            disabled={approval === undefined}
            onChange={() => onChange(option.approval)}
          />
          <span>
            <strong>{textOf(option.label)}</strong> <span className="muted">{textOf(option.description)}</span>
          </span>
        </label>
      ))}
      <p className="muted">{t`Explain mode never runs every command. Your own deny and ask rules (larkcode permissions) always win.`}</p>
    </fieldset>
  );
}
