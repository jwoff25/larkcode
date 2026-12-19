import type { CodeToken } from "./highlight.js";

/** A line of code in its highlighted tokens, or as plain text when there are none or they don't match the line. */
export function TokenText({ text, tokens }: { text: string; tokens: readonly CodeToken[] | undefined }) {
  if (!tokens || tokens.map((t) => t.content).join("") !== text) return <>{text}</>;
  return (
    <>
      {tokens.map((token, i) => (
        <span
          // Tokens of one line never reorder, so their position is a stable key.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          key={i}
          style={{
            color: token.color,
            fontStyle: token.isItalic ? "italic" : undefined,
            fontWeight: token.isBold ? "bold" : undefined,
          }}
        >
          {token.content}
        </span>
      ))}
    </>
  );
}
