import { t } from "@larkcode/i18n";
import type { Command } from "./config.js";

/** The result of `parseCommandLine`: the program and its arguments, or why the text can't be split. */
export type ParsedCommandLine = { ok: true; command: Command } | { ok: false; error: string };

/**
 * Splits a command as a person types it, such as `npm run "build all"`, into a program and its arguments. Words are
 * separated by spaces; single or double quotes keep spaces in a word, and a backslash inside double quotes escapes
 * `"` or `\`. Nothing else is special: commands run without a shell, so `&&`, `|` and `$VAR` are passed as they are.
 */
export function parseCommandLine(text: string): ParsedCommandLine {
  const words: string[] = [];
  let word: string | undefined;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quote) {
      const next = text.charAt(i + 1);
      if (char === quote) quote = undefined;
      else if (quote === '"' && char === "\\" && (next === '"' || next === "\\")) {
        word = (word ?? "") + next;
        i += 1;
      } else word = (word ?? "") + char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= "";
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? "") + char;
  }
  if (quote)
    return { ok: false, error: quote === '"' ? t`A double quote isn't closed.` : t`A single quote isn't closed.` };
  if (word !== undefined) words.push(word);
  if (words.length === 0) return { ok: false, error: t`Enter a command.` };
  if (words.some((w) => w === "")) return { ok: false, error: t`A command can't have an empty argument.` };
  return { ok: true, command: words };
}

/** Writes `command` back as text that `parseCommandLine` reads as the same command. */
export function formatCommandLine(command: readonly string[]): string {
  return command.map((word) => (/^[^\s"'\\]+$/.test(word) ? word : `"${word.replace(/["\\]/g, "\\$&")}"`)).join(" ");
}
