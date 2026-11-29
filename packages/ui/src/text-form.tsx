import { type FormEvent, useId, useState } from "react";

type Props = {
  label: string;
  submitLabel: string;
  disabled: boolean;
  placeholder?: string;
  /** Called with the trimmed text; the field clears afterwards. */
  onSubmit: (text: string) => void;
};

/** A labelled text area with a submit button, for requests and feedback. Empty text can't be sent. */
export function TextForm({ label, submitLabel, disabled, placeholder, onSubmit }: Props) {
  const [text, setText] = useState("");
  const id = useId();
  const trimmed = text.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (trimmed === "") return;
    onSubmit(trimmed);
    setText("");
  };
  return (
    <form className="text-form" onSubmit={submit}>
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        value={text}
        rows={3}
        placeholder={placeholder}
        onChange={(event) => setText(event.target.value)}
        disabled={disabled}
      />
      <button type="submit" disabled={disabled || trimmed === ""}>
        {submitLabel}
      </button>
    </form>
  );
}
