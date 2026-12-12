import type { ReactNode } from "react";

/** One item of a Markdown list: its first paragraph, then anything nested under it (more paragraphs, sub-lists). */
export interface MarkdownListItem {
  text: string;
  children: MarkdownBlock[];
}

/** A block of Markdown text, as `parseBlocks` understands it. */
export type MarkdownBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { kind: "code"; text: string }
  | { kind: "quote"; blocks: MarkdownBlock[] }
  | { kind: "rule" };

const FENCE = /^ {0,3}(```|~~~)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const LIST_ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])(?:[ \t]+|$)/;

/** Whether `line` opens a block of its own, so it can't continue the paragraph or list item above it. */
function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line);
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** The heading's text without the closing #s some writers add (`## Goal ##`). */
function headingText(raw: string | undefined): string {
  return (raw ?? "").replace(/\s+#+$/, "").replace(/^#+$/, "");
}

/**
 * Splits Markdown into blocks: paragraphs, `#` headings, `-`/`*`/`1.` lists (nested by indenting), `>` quotes,
 * ``` fences and `---` rules. Tables and HTML aren't understood and stay plain text; nothing is ever rendered as HTML.
 */
export function parseBlocks(text: string): MarkdownBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";

    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const marker = fence[1] ?? "```";
      const code: string[] = [];
      for (i++; i < lines.length && !(lines[i] ?? "").trimStart().startsWith(marker); i++) code.push(lines[i] ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      i++;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const level = (heading[1] ?? "#").length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ kind: "heading", level, text: headingText(heading[2]) });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i] ?? ""); i++) quoted.push((lines[i] ?? "").replace(QUOTE, ""));
      blocks.push({ kind: "quote", blocks: parseBlocks(quoted.join("\n")) });
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      flush();
      i = parseList(lines, i, blocks);
      continue;
    }

    if (line.trim() === "") flush();
    else paragraph.push(line.trim());
    i++;
  }
  flush();
  return blocks;
}

/** Parses the list that starts at `lines[start]` into `blocks`; returns the index of the first line after it. */
function parseList(lines: readonly string[], start: number, blocks: MarkdownBlock[]): number {
  const first = LIST_ITEM.exec(lines[start] ?? "");
  const ordered = first?.[3] !== undefined;
  const markerIndent = (first?.[1] ?? "").length;
  const list: Extract<MarkdownBlock, { kind: "list" }> = {
    kind: "list",
    ordered,
    start: ordered ? Number(first?.[3]) : 1,
    items: [],
  };
  blocks.push(list);

  let i = start;
  while (i < lines.length) {
    const match = LIST_ITEM.exec(lines[i] ?? "");
    if (!match || (match[3] !== undefined) !== ordered || (match[1] ?? "").length > markerIndent + 1) break;
    const contentIndent = (match[0] ?? "").length;
    const body = [(lines[i] ?? "").slice(contentIndent)];
    i++;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (line.trim() === "") {
        // A blank line ends the item unless the next text is indented under it.
        let next = i + 1;
        while (next < lines.length && (lines[next] ?? "").trim() === "") next++;
        if (next < lines.length && indentOf(lines[next] ?? "") >= contentIndent) {
          for (; i < next; i++) body.push("");
          continue;
        }
        break;
      }
      if (indentOf(line) >= Math.min(contentIndent, markerIndent + 2)) {
        body.push(line.slice(Math.min(indentOf(line), contentIndent)));
        i++;
        continue;
      }
      // A lazy continuation: an unindented line that carries on the item's paragraph.
      if (!startsBlock(line) && (lines[i - 1] ?? "").trim() !== "") {
        body.push(line.trim());
        i++;
        continue;
      }
      break;
    }
    const children = parseBlocks(body.join("\n"));
    const lead = children[0];
    const text = lead?.kind === "paragraph" ? lead.text : "";
    list.items.push({ text, children: lead?.kind === "paragraph" ? children.slice(1) : children });

    // Blank lines between items keep the list going when another item of the same kind follows.
    let next = i;
    while (next < lines.length && (lines[next] ?? "").trim() === "") next++;
    const sibling = LIST_ITEM.exec(lines[next] ?? "");
    if (!sibling || (sibling[3] !== undefined) !== ordered) break;
    i = next;
  }
  return i;
}

const INLINE =
  /`([^`\n]+)`|\*\*(?=\S)(.+?)\*\*|__(?=\S)(.+?)__|~~(?=\S)(.+?)~~|\*(?=[^\s*])(.+?)\*|(?<![\w])_(?=[^\s_])(.+?)_(?![\w])|\[([^\]\n]+)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/g;

/**
 * Inline Markdown as React nodes: `code`, **bold**, *italic*, ~~struck~~ and [links](url). A link shows its text
 * with the address as a tooltip but isn't followed, so nothing in a model's reply can navigate the app. Never renders
 * HTML from the text.
 */
export function renderInline(text: string, keyPrefix = ""): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const key = `${keyPrefix}${index}`;
    const [, code, bold, boldUnderscore, struck, em, emUnderscore, linkText, href] = match;
    if (code !== undefined) nodes.push(<code key={key}>{code}</code>);
    else if (bold !== undefined || boldUnderscore !== undefined) {
      nodes.push(<strong key={key}>{renderInline(bold ?? boldUnderscore ?? "", `${key}-`)}</strong>);
    } else if (struck !== undefined) nodes.push(<del key={key}>{renderInline(struck, `${key}-`)}</del>);
    else if (em !== undefined || emUnderscore !== undefined) {
      nodes.push(<em key={key}>{renderInline(em ?? emUnderscore ?? "", `${key}-`)}</em>);
    } else {
      nodes.push(
        <span key={key} className="md-link" title={href}>
          {renderInline(linkText ?? "", `${key}-`)}
        </span>,
      );
    }
    last = index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function renderBlocks(blocks: readonly MarkdownBlock[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, i) => {
    const key = `${keyPrefix}${block.kind}-${i}`;
    switch (block.kind) {
      case "code":
        return (
          <pre key={key} className="md-code">
            {block.text}
          </pre>
        );
      case "heading": {
        const Tag = `h${block.level}` as const;
        return (
          <Tag key={key} className={`md-heading md-h${block.level}`}>
            {renderInline(block.text)}
          </Tag>
        );
      }
      case "quote":
        return (
          <blockquote key={key} className="md-quote">
            {renderBlocks(block.blocks, `${key}-`)}
          </blockquote>
        );
      case "rule":
        return <hr key={key} className="md-rule" />;
      case "list": {
        const items = block.items.map((item, j) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed once written and may repeat an entry, so its position is part of its identity.
          <li key={`${j}-${item.text}`}>
            {renderInline(item.text)}
            {renderBlocks(item.children, `${key}-${j}-`)}
          </li>
        ));
        return block.ordered ? (
          <ol key={key} start={block.start === 1 ? undefined : block.start}>
            {items}
          </ol>
        ) : (
          <ul key={key}>{items}</ul>
        );
      }
      default:
        return <p key={key}>{renderInline(block.text)}</p>;
    }
  });
}

/** Markdown text (a chat reply, the spec) rendered with `parseBlocks` and `renderInline`. */
export function Markdown({ text }: { text: string }) {
  return <>{renderBlocks(parseBlocks(text), "")}</>;
}
