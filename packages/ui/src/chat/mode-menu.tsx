import type { ChatMode } from "@larkcode/schema";
import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Code, ListPlan } from "../icons.js";

/** The chat modes, as the mode menu lists them. */
export const CHAT_MODES: ReadonlyArray<{ mode: ChatMode; label: string; description: string }> = [
  {
    mode: "code",
    label: "Code",
    description: "Answers questions and does small changes in a few chunks. Offers a full plan for bigger work.",
  },
  {
    mode: "plan",
    label: "Plan",
    description: "Every change starts with a spec you review, then a full chunk plan.",
  },
];

/**
 * The mode dropdown beside the chat box, like Claude Code's: a small button showing the mode that opens a menu of
 * modes. Shift+Tab in the chat box switches mode too.
 */
export function ModeMenu({ mode, onChange }: { mode: ChatMode; onChange: (mode: ChatMode) => void }) {
  const [isOpen, setOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const current = CHAT_MODES.find((m) => m.mode === mode) ?? CHAT_MODES[0];

  useEffect(() => {
    if (!isOpen) return;
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [isOpen]);

  return (
    <div className="mode-menu" ref={root}>
      <button
        type="button"
        className="mode-button"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        title="Switch mode (Shift+Tab)"
        onClick={() => setOpen(!isOpen)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        {mode === "plan" ? <ListPlan size={13} /> : <Code size={13} />}
        <span>{current?.label}</span>
        <ChevronDown size={11} />
      </button>
      {isOpen ? (
        <div className="mode-popover" role="menu" id={menuId} aria-label="Mode">
          {CHAT_MODES.map((option) => (
            <button
              key={option.mode}
              type="button"
              role="menuitemradio"
              aria-checked={option.mode === mode}
              className="mode-option"
              onClick={() => {
                onChange(option.mode);
                setOpen(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setOpen(false);
              }}
            >
              <span className="mode-option-icon">
                {option.mode === "plan" ? <ListPlan size={14} /> : <Code size={14} />}
              </span>
              <span className="mode-option-text">
                <span className="mode-option-label">{option.label}</span>
                <span className="mode-option-description">{option.description}</span>
              </span>
              <span className="mode-option-check">{option.mode === mode ? <Check size={13} /> : null}</span>
            </button>
          ))}
          <div className="mode-popover-hint">Shift+Tab to switch</div>
        </div>
      ) : null}
    </div>
  );
}

/** The other mode, for Shift+Tab. */
export function nextMode(mode: ChatMode): ChatMode {
  return mode === "code" ? "plan" : "code";
}
