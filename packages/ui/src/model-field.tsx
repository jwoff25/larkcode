import { t } from "@larkcode/i18n";
import type { ModelListView } from "@larkcode/rpc";
import { type KeyboardEvent, type MouseEvent, useEffect, useId, useRef, useState } from "react";
import { FieldError } from "./form-fields.js";
import { formatContextWindow, type ModelOption, matchingModels } from "./model-options.js";

type Props = {
  label: string;
  value: string;
  /** Identifies whose models these are; the list is loaded again when it changes. */
  source: string;
  /** Gets the models to choose from. Called when the list opens. */
  loadModels: () => Promise<ModelListView>;
  placeholder?: string;
  error?: string | undefined;
  disabled?: boolean;
  onChange: (value: string) => void;
};

type Loaded = { source: string } & ({ list: ModelListView } | { error: string });

/**
 * A model's name, picked from the provider's models or typed. Typing searches the list; a name that isn't in it is
 * used as typed, since no list has every model.
 */
export function ModelField(props: Props) {
  const { label, value, source, loadModels, placeholder, error, disabled, onChange } = props;
  const [isOpen, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
  /** What was typed since the list opened: until then it shows every model, not just the current one. */
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const currentSource = useRef(source);
  currentSource.current = source;
  const id = useId();
  const listId = useId();
  const noteId = useId();

  const current = loaded?.source === source ? loaded : undefined;
  const list = current && "list" in current ? current.list : undefined;
  const options = matchingModels(list?.models ?? [], query);
  const active = options[activeIndex];
  const isUnlisted =
    list !== undefined && list.models.length > 0 && value !== "" && !list.models.some((model) => model.id === value);

  // The menu opens inside a scrolling dialog, and the arrow keys move through a scrolling list. jsdom has no
  // scrollIntoView.
  useEffect(() => {
    if (isOpen) menuRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [isOpen]);
  useEffect(() => {
    if (activeIndex >= 0)
      menuRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex]);

  const load = async () => {
    let result: Loaded;
    try {
      result = { source, list: await loadModels() };
    } catch (err) {
      result = { source, error: err instanceof Error ? err.message : String(err) };
    }
    // The provider may have changed while its list was on the way.
    if (currentSource.current === source) setLoaded(result);
  };
  const open = (typed: string) => {
    setQuery(typed);
    setActiveIndex(typed === "" ? -1 : 0);
    if (isOpen) return;
    setOpen(true);
    void load();
  };
  const close = () => setOpen(false);
  const pick = (model: ModelOption) => {
    onChange(model.id);
    close();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!isOpen) return open("");
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((index) => Math.max(0, Math.min(options.length - 1, index + step)));
    } else if (event.key === "Enter" && isOpen) {
      // Enter chooses here; it saves the dialog only once the list is closed.
      event.preventDefault();
      if (active) pick(active);
      else close();
    } else if (event.key === "Escape" && isOpen) {
      // Only the list closes, not the dialog around it.
      event.stopPropagation();
      close();
    }
  };
  // The list is open only while the input has the focus, so clicking or scrolling the list mustn't take it.
  const keepFocus = (event: MouseEvent) => event.preventDefault();

  const describedBy = error || isUnlisted ? noteId : undefined;
  return (
    <div className="field model-field">
      <label htmlFor={id}>{label}</label>
      <div className="model-input">
        <input
          ref={inputRef}
          id={id}
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={isOpen && active ? `${listId}-${activeIndex}` : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          autoComplete="off"
          spellCheck={false}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(event) => {
            onChange(event.target.value);
            open(event.target.value);
          }}
          onClick={(event) => {
            if (isOpen) return;
            // So typing searches instead of adding to the current name; a second click places the cursor.
            event.currentTarget.select();
            open("");
          }}
          onKeyDown={onKeyDown}
          onBlur={close}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={t`Show models for ${label}`}
          disabled={disabled}
          onMouseDown={keepFocus}
          onClick={() => {
            inputRef.current?.focus();
            if (isOpen) close();
            else open("");
          }}
        >
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
      </div>
      {isOpen ? (
        <div className="model-menu" ref={menuRef}>
          <div
            role="listbox"
            id={listId}
            tabIndex={-1}
            aria-label={t`Models for ${label}`}
            className="model-options"
            onMouseDown={keepFocus}
          >
            {options.map((model, i) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the input handles the keys, as in any combobox
              <div
                key={model.id}
                id={`${listId}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === activeIndex}
                className={model.id === value ? "model-option chosen" : "model-option"}
                onClick={() => pick(model)}
              >
                <span className="model-id">{model.id}</span>
                <span className="muted">{optionDetails(model)}</span>
              </div>
            ))}
          </div>
          <p role="status" className="muted model-menu-note">
            {menuNote({ current, query, matches: options.length })}
          </p>
        </div>
      ) : null}
      {error ? (
        <FieldError id={noteId}>{error}</FieldError>
      ) : isUnlisted && !isOpen ? (
        <span id={noteId} className="muted field-note">{t`Not in the list of models. It's used as typed.`}</span>
      ) : null}
    </div>
  );
}

function optionDetails({ id, name, contextWindow }: ModelOption): string {
  const context = contextWindow === null ? "" : t`${formatContextWindow(contextWindow)} context`;
  return [name === id ? "" : name, context].filter(Boolean).join(" · ");
}

/** What the line under the list says: that it is loading, why it is empty, or where it came from. */
function menuNote(menu: { current: Loaded | undefined; query: string; matches: number }): string {
  const { current, query, matches } = menu;
  if (!current) return t`Getting the models…`;
  if ("error" in current) return t`Couldn't get the models. ${current.error}`;
  const { models, from, problem } = current.list;
  if (models.length === 0) return t`${problem ?? t`The provider lists no models.`} You can still type a name.`;
  const source =
    from === "account"
      ? t`From the provider.`
      : t`From models.dev, so your account may not have them all. ${problem ?? ""}`.trim();
  if (matches === 0) return t`No model matches "${query}". It's used as typed. ${source}`;
  return source;
}
