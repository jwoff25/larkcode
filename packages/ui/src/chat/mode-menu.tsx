import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { ChatMode } from "@larkcode/schema";
import { useEffect, useId, useRef, useState } from "react";
import { Book, Check, ChevronDown, Code, ListPlan } from "../icons.js";

/** The chat modes, as the mode menu lists them. */
export const CHAT_MODES: ReadonlyArray<{ mode: ChatMode; label: Message; description: Message }> = [
  {
    mode: "code",
    label: msg("Code"),
    description: msg("Answers questions and does small changes in one chunk. Offers a full plan for bigger work."),
  },
  {
    mode: "plan",
    label: msg("Plan"),
    description: msg(
      "Every change starts with a High Level Design (HLD) you review, then a Low Level Design (LLD) with the chunks.",
    ),
  },
  {
    mode: "explain",
    label: msg("Explain"),
    description: msg("Read-only. Explains the HLD, LLD and code, and keeps notes beside the code. Nothing changes."),
  },
];

/** The icon for a mode, at `size`. */
export function ModeIcon({ mode, size }: { mode: ChatMode; size: number }) {
  if (mode === "plan") return <ListPlan size={size} />;
  if (mode === "explain") return <Book size={size} />;
  return <Code size={size} />;
}

/**
 * The mode dropdown beside the chat box, like Claude Code's: a small button showing the mode that opens a menu of
 * modes. Shift+Tab in the chat box switches mode too.
 */
export function ModeMenu({
  mode,
  onChange,
  disabled = false,
}: {
  mode: ChatMode;
  onChange: (mode: ChatMode) => void;
  /** While LarkCode is working: the mode can't change under an action in progress. */
  disabled?: boolean;
}) {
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
        className={`mode-button mode-${mode}`}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        title={t`Switch mode (Shift+Tab)`}
        onClick={() => setOpen(!isOpen)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <ModeIcon mode={mode} size={13} />
        <span>{current ? textOf(current.label) : null}</span>
        <ChevronDown size={11} />
      </button>
      {isOpen ? (
        <div className="mode-popover" role="menu" id={menuId} aria-label={t`Mode`}>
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
                <ModeIcon mode={option.mode} size={14} />
              </span>
              <span className="mode-option-text">
                <span className="mode-option-label">{textOf(option.label)}</span>
                <span className="mode-option-description">{textOf(option.description)}</span>
              </span>
              <span className="mode-option-check">{option.mode === mode ? <Check size={13} /> : null}</span>
            </button>
          ))}
          <div className="mode-popover-hint">{t`Shift+Tab to switch`}</div>
        </div>
      ) : null}
    </div>
  );
}

/** The mode after `mode` in the menu, for Shift+Tab: code, plan, explain, then code again. */
export function nextMode(mode: ChatMode): ChatMode {
  const index = CHAT_MODES.findIndex((m) => m.mode === mode);
  return CHAT_MODES[(index + 1) % CHAT_MODES.length]?.mode ?? "code";
}
