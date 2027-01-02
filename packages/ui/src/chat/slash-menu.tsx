import { t, textOf } from "@larkcode/i18n";
import { useEffect, useRef } from "react";
import type { SlashCommand } from "./slash-commands.js";

type Props = {
  id: string;
  commands: readonly SlashCommand[];
  activeIndex: number;
  onHover: (index: number) => void;
  onPick: (command: SlashCommand) => void;
};

/** The id of an option in the menu `menuId`, for the chat box to point assistive tech at the active one. */
export function slashOptionId(menuId: string, command: SlashCommand): string {
  return `${menuId}-${command.name}`;
}

/** The commands that match what is typed after a slash, above the chat box. The keyboard stays in the box. */
export function SlashMenu({ id, commands, activeIndex, onHover, onPick }: Props) {
  const active = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls whenever another option becomes the active one.
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex]);
  return (
    <div className="slash-menu" role="listbox" id={id} aria-label={t`Commands`}>
      {commands.map((command, i) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: the chat box keeps the focus and handles the keys.
        <div
          key={command.name}
          id={slashOptionId(id, command)}
          ref={i === activeIndex ? active : undefined}
          role="option"
          tabIndex={-1}
          aria-selected={i === activeIndex}
          className="slash-option"
          onMouseMove={() => onHover(i)}
          // Keeps the focus in the chat box.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(command)}
        >
          <span className="slash-name">
            /{command.name}
            {command.argument ? <span className="slash-argument"> [{textOf(command.argument)}]</span> : null}
          </span>
          <span className="slash-description">{textOf(command.description)}</span>
        </div>
      ))}
    </div>
  );
}
