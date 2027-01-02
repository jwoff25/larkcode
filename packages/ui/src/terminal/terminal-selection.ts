import { t } from "@larkcode/i18n";
import { MAX_CODE_SELECTION_CHARS, type TerminalSelection } from "@larkcode/schema";

/** Put before terminal output that was cut to fit, so the models (and the user) know its start is missing. */
export const earlierOutputLeftOut = (): string => t`[earlier output left out]`;

/**
 * Text selected in terminal `terminal` (its number in the panel) as output to ask LarkCode about: spaces at the ends
 * of lines and blank lines around it are dropped. Output longer than a message can carry keeps its end, where errors
 * and the latest results usually are, from the start of a line. Undefined when nothing but blank space is selected.
 */
export function terminalSelection(text: string, terminal: number, shell?: string): TerminalSelection | undefined {
  const cleaned = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
  if (cleaned.trim() === "") return undefined;
  return { view: "terminal", terminal, ...(shell ? { shell } : {}), text: fitOutput(cleaned) };
}

function fitOutput(text: string): string {
  if (text.length <= MAX_CODE_SELECTION_CHARS) return text;
  const room = MAX_CODE_SELECTION_CHARS - earlierOutputLeftOut().length - 1;
  const tail = text.slice(-room);
  const lineStart = tail.indexOf("\n");
  // A single huge line has no line start to cut at; keep its end as it is.
  const kept = lineStart === -1 || lineStart === tail.length - 1 ? tail : tail.slice(lineStart + 1);
  return `${earlierOutputLeftOut()}\n${kept}`;
}
