import { t } from "@larkcode/i18n";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Question } from "../icons.js";

/** Where the user right-clicked, in window coordinates. */
export type TerminalMenuPlace = { x: number; y: number };

type Props = {
  place: TerminalMenuPlace;
  /** False when nothing is selected: the menu then says how to ask, with its items disabled. */
  hasSelection: boolean;
  onAsk: () => void;
  onCopy: () => void;
  onClose: () => void;
};

/** Space kept between the menu and the window's edges. */
const EDGE = 8;

/** `place` moved so a menu of `size` stays inside a window of `bounds`. */
export function placeMenu(
  place: TerminalMenuPlace,
  size: { width: number; height: number },
  bounds: { width: number; height: number },
): TerminalMenuPlace {
  const x = Math.min(place.x, bounds.width - size.width - EDGE);
  // A menu with no room below the pointer opens above it.
  const y = place.y + size.height + EDGE > bounds.height ? place.y - size.height : place.y;
  return { x: Math.max(EDGE, x), y: Math.max(EDGE, y) };
}

/**
 * The terminal's right-click menu: ask LarkCode about the selected output, or copy it. It takes the focus, so the
 * arrow keys move between its items and Escape closes it; clicking elsewhere closes it too.
 */
export function TerminalMenu({ place, hasSelection, onAsk, onCopy, onClose }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(place);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    setShown(placeMenu(place, { width, height }, { width: window.innerWidth, height: window.innerHeight }));
    (element.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? element).focus();
  }, [place]);

  useEffect(() => {
    const closeOutside = (event: MouseEvent) => {
      if (!(event.target instanceof Node && root.current?.contains(event.target))) onCloseRef.current();
    };
    const close = () => onCloseRef.current();
    document.addEventListener("mousedown", closeOutside, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", closeOutside, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...(root.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (items.length === 0) return;
    const at = items.findIndex((item) => item === document.activeElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    items[(at + step + items.length) % items.length]?.focus();
  };

  return (
    <div
      ref={root}
      className="popover terminal-menu"
      role="menu"
      aria-label={t`Terminal`}
      tabIndex={-1}
      style={{ left: shown.x, top: shown.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button type="button" role="menuitem" className="terminal-menu-item" disabled={!hasSelection} onClick={onAsk}>
        <Question size={13} />
        {t`Ask LarkCode about this`}
      </button>
      <button
        type="button"
        role="menuitem"
        className="terminal-menu-item"
        disabled={!hasSelection}
        onClick={onCopy}
      >{t`Copy`}</button>
      {hasSelection ? null : <p className="terminal-menu-hint">{t`Select some output first, then ask about it.`}</p>}
    </div>
  );
}
