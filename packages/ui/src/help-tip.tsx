import { type Message, msg, textOf } from "@larkcode/i18n";
import { type MouseEvent, useId } from "react";
import { Question } from "./icons.js";

/** What the High Level Design is, for its help tip. */
export const HLD_HELP = msg(
  "The High Level Design says what will be built and why, in plain terms: the problem, the background, a suggested tech stack, the requirements, the architecture and the risks. It names no code or files, so you can judge it before any code exists. Once you approve it, LarkCode writes the Low Level Design.",
);

/** What the Low Level Design is, for its help tip. */
export const LLD_HELP = msg(
  "The Low Level Design says how it will be built: the file structure, the architecture in detail, a diagram for each user flow, the data schemas, and short excerpts or pseudocode for the tricky parts. LarkCode writes each chunk's code from it.",
);

/**
 * A small ? button that shows `text` while it is hovered or focused. `label` names what it explains, for screen
 * readers. Clicking it does nothing else, so it can sit inside a `<summary>` without toggling it.
 */
export function HelpTip({ label, text }: { label: string; text: Message }) {
  const id = useId();
  const stop = (event: MouseEvent) => event.preventDefault();
  return (
    <span className="help-tip">
      <button type="button" className="help-tip-button" aria-label={label} aria-describedby={id} onClick={stop}>
        <Question size={12} />
      </button>
      <span role="tooltip" id={id} className="help-tip-text">
        {textOf(text)}
      </span>
    </span>
  );
}
