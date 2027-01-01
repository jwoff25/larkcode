/**
 * How many blank characters in a row end a JSON answer. Nothing real has this many: in a JSON string line breaks and
 * tabs are escaped, so only plain spaces could add up, and no code is indented this far.
 */
export const MAX_BLANK_RUN = 2_000;

/**
 * Notices an answer that has turned into nothing but blanks. In JSON mode an API doesn't let a model stop while a
 * bracket is open, so one that forgot a bracket and thinks it is done writes blanks instead: 325,000 of them, over four
 * minutes, after an answer of 2,800 characters (seen with DeepSeek on the Token Plan).
 */
export class BlankRun {
  private length = 0;

  /** Adds a piece of the answer. True once the answer ends in `MAX_BLANK_RUN` blanks. */
  push(text: string): boolean {
    const blanks = text.length - text.trimEnd().length;
    this.length = blanks === text.length ? this.length + blanks : blanks;
    return this.length >= MAX_BLANK_RUN;
  }
}

/**
 * `text` without the blanks at its end, and with the brackets closed that its JSON value left open, so it can be read
 * and corrected in place. Text that stops inside a string is only trimmed: what is missing there isn't known.
 */
export function closeJson(text: string): string {
  const trimmed = text.trimEnd();
  const start = trimmed.search(/[{[]/);
  if (start === -1) return trimmed;
  const open: string[] = [];
  let isInString = false;
  for (let i = start; i < trimmed.length; i++) {
    const char = trimmed[i];
    if (isInString) {
      if (char === "\\") i++;
      else if (char === '"') isInString = false;
    } else if (char === '"') isInString = true;
    else if (char === "{") open.push("}");
    else if (char === "[") open.push("]");
    else if (char === "}" || char === "]") open.pop();
  }
  return isInString ? trimmed : trimmed + open.reverse().join("");
}
