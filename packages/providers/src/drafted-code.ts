/** Opens or closes a block of code in Markdown. */
const FENCE = /^\s*(?:```|~~~)/;

/** An indented line that isn't a point of a list, whose text or indentation continues the line before it. */
const INDENTED = /^(?: {2,}|\t)\s*(?![-*+•] |\d+[.)] )\S/;

/** What lines of code end in, or have in them, and lines of prose hardly ever. */
const CODE_MARKS = /[{}();,:[\]>]\s*$|\w\(|[=!<>]=|\s:?=\s|=>|->|<\/?\w/;

/** The start and end of a block that isn't indented itself. */
const BLOCK_EDGE = /^(?![-*+•] |\d+[.)] )(?:\S.*[{;]|[)\]}]+[;,]?)\s*$/;

/**
 * Counts the lines of code a model writes in its thoughts, as they stream. Thinking models often draft what they are
 * about to write, whole and in any language, and then write it again as their answer.
 */
export class DraftedCode {
  private rest = "";
  private isFenced = false;
  private count = 0;

  /** Adds a piece of the thoughts, and returns how many lines of code they hold so far. */
  push(delta: string): number {
    const lines = (this.rest + delta).split("\n");
    this.rest = lines.pop() ?? "";
    for (const line of lines) {
      if (FENCE.test(line)) this.isFenced = !this.isFenced;
      else if (line.trim() !== "" && (this.isFenced || isCode(line))) this.count += 1;
    }
    return this.count;
  }
}

function isCode(line: string): boolean {
  return BLOCK_EDGE.test(line) || (INDENTED.test(line) && CODE_MARKS.test(line));
}
