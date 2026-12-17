import { type CodeSelection, describeCodeSelection } from "@larkcode/schema";

/** `text` in a Markdown code fence longer than any run of backticks inside it, so the fence can't close early. */
export function fenced(text: string, language = ""): string {
  const longestRun = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}${language}\n${text.replace(/\n$/, "")}\n${fence}`;
}

/**
 * `message` as the models read it when the user selected code to ask about: the selected lines first, quoted with
 * their line numbers, then the message, which is about them. Without a selection, `message` as it is.
 */
export function withCodeSelection(message: string, code: CodeSelection | undefined): string {
  if (!code) return message;
  const where =
    code.view === "diff"
      ? `The user selected ${describeCodeSelection(code)} in the chunk's diff (lines marked + were added, - removed; ` +
        "removed lines are numbered as the file was, the others as it is now):"
      : `The user selected ${describeCodeSelection(code)}, as the file is now:`;
  const numbered = code.view === "file" ? numberFrom(code.text, code.range.startLine) : code.text;
  return `${where}\n${fenced(numbered)}\n\nTheir message is about those lines:\n${message}`;
}

/** A short note of the code a message asked about, for the conversation history the models see, or "" for none. */
export function codeSelectionNote(code: CodeSelection | undefined): string {
  return code ? ` [about ${describeCodeSelection(code)}]` : "";
}

/** Each line of `text` prefixed with its number, counting from `first`, as `numberLines` numbers whole files. */
function numberFrom(text: string, first: number): string {
  const lines = text.replace(/\n$/, "").split("\n");
  const width = String(first + lines.length - 1).length;
  return lines.map((line, i) => `${String(first + i).padStart(width)} | ${line}`).join("\n");
}
