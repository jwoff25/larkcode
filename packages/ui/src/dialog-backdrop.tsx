import { type MouseEvent, type ReactNode, useRef } from "react";

type Props = {
  /** Whether a click outside the dialog closes it. False while closing would lose what the user typed. */
  canDismiss: boolean;
  onDismiss: () => void;
  children: ReactNode;
};

/** The dimmed page behind a dialog. Clicking it closes the dialog when nothing would be lost. */
export function DialogBackdrop({ canDismiss, onDismiss, children }: Props) {
  // A click counts only when it also began outside: selecting text in the dialog may end with the pointer out here.
  const isPressedOutside = useRef(false);
  const isOutside = (event: MouseEvent) => event.target === event.currentTarget;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the mouse; every dialog has a button to close it
    // biome-ignore lint/a11y/useKeyWithClickEvents: see above
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        isPressedOutside.current = isOutside(event);
      }}
      onClick={(event) => {
        if (isPressedOutside.current && isOutside(event) && canDismiss) onDismiss();
      }}
    >
      {children}
    </div>
  );
}
