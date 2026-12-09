import type { ReactNode } from "react";

/** A block of chat text: a paragraph, or a bulleted or numbered list. */
export type MarkdownBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; text: string };

const BULLET = /^\s*[-*]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;

/**
 * Splits chat text into blocks: blank lines separate paragraphs, lines starting with `- ` or `1. ` make lists, and
 * ``` fences make code blocks. Only this light subset of Markdown is understood; everything else stays text.
 */
export function parseBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trimStart().startsWith("```")) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !(lines[i] ?? "").trimStart().startsWith("```"); i++) code.push(lines[i] ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const ordered = NUMBERED.test(line);
    if (BULLET.test(line) || ordered) {
      flush();
      const pattern = ordered ? NUMBERED : BULLET;
      const last = blocks.at(-1);
      const item = line.replace(pattern, "");
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item);
      else blocks.push({ kind: "list", ordered, items: [item] });
      continue;
    }
    if (line.trim() === "") flush();
    else paragraph.push(line);
  }
  flush();
  return blocks;
}

/** Inline Markdown as React nodes: `code` and **bold**. Never renders HTML from the text. */
export function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const token = match[0];
    nodes.push(
      token.startsWith("`") ? (
        <code key={index}>{token.slice(1, -1)}</code>
      ) : (
        <strong key={index}>{token.slice(2, -2)}</strong>
      ),
    );
    last = index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** Chat text rendered with the light Markdown of `parseBlocks` and `renderInline`. */
export function Markdown({ text }: { text: string }) {
  return (
    <>
      {parseBlocks(text).map((block, i) => {
        const key = `${block.kind}-${i}`;
        if (block.kind === "code") {
          return (
            <pre key={key} className="md-code">
              {block.text}
            </pre>
          );
        }
        if (block.kind === "list") {
          const items = block.items.map((item, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed once written and may repeat an entry, so its position is part of its identity.
            <li key={`${j}-${item}`}>{renderInline(item)}</li>
          ));
          return block.ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>;
        }
        return <p key={key}>{renderInline(block.text)}</p>;
      })}
    </>
  );
}
