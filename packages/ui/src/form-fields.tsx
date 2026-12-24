import { type ReactNode, useId } from "react";

/** A labelled text input, with its error (if any) below it and announced with it. */
type TextFieldProps = {
  label: string;
  value: string;
  error?: string | undefined;
  disabled?: boolean;
  placeholder?: string;
  inputMode?: "numeric" | "decimal";
  /** Values to offer as the user types; any other can still be typed. */
  suggestions?: readonly { id: string; name: string }[] | undefined;
  onChange: (value: string) => void;
};

export function TextField(props: TextFieldProps) {
  const { label, value, error, disabled, placeholder, inputMode, suggestions = [], onChange } = props;
  const listId = useId();
  const id = useId();
  const errorId = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        inputMode={inputMode}
        list={suggestions.length > 0 ? listId : undefined}
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {suggestions.length > 0 ? (
        <datalist id={listId}>
          {suggestions.map((suggestion) => (
            <option key={suggestion.id} value={suggestion.id}>
              {suggestion.name}
            </option>
          ))}
        </datalist>
      ) : null}
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}

/** A labelled drop-down of `options`, each shown by its label. */
type SelectFieldProps<T extends string> = {
  label: string;
  value: T;
  options: readonly T[];
  labels: Readonly<Record<T, string>>;
  onChange: (value: string) => void;
};

export function SelectField<T extends string>({ label, value, options, labels, onChange }: SelectFieldProps<T>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option} value={option}>
            {labels[option]}
          </option>
        ))}
      </select>
    </div>
  );
}

/** A field's problem, in the error colour. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <span id={id} className="field-error">
      {children}
    </span>
  );
}
