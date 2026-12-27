import type { CSSProperties } from "react";

/** The columns a tab takes in code views; `tab-size` in styles.css matches. */
const TAB_SIZE = 4;
/** Deeper lines wrap to this column, so heavily indented code keeps room for its text in a narrow panel. */
const MAX_INDENT = 24;

/** Sets how far a code line's wrapped rows are indented: level with the line's own first character. */
export function wrapIndent(line: string): CSSProperties | undefined {
  let columns = 0;
  for (const char of line) {
    if (char === "\t") columns += TAB_SIZE - (columns % TAB_SIZE);
    else if (char === " ") columns += 1;
    else break;
  }
  if (columns === 0) return undefined;
  return { "--wrap-indent": `${Math.min(columns, MAX_INDENT)}ch` } as CSSProperties;
}
