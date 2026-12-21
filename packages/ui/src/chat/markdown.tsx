import type { ReactNode } from "react";
import { CodeBlock } from "../code-block.js";
import { MermaidDiagram } from "./mermaid-diagram.js";
import { ScreenMock } from "./screen-mock.js";

/** One item of a Markdown list: its first paragraph, then anything nested under it (more paragraphs, sub-lists). */
export interface MarkdownListItem {
  text: string;
  children: MarkdownBlock[];
}

/** How a table column is aligned; undefined leaves it to the stylesheet. */
export type TableAlign = "left" | "center" | "right" | undefined;

/** A block of Markdown text, as `parseBlocks` understands it. */
export type MarkdownBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { kind: "code"; text: string; lang?: string; meta?: string }
  | { kind: "quote"; blocks: MarkdownBlock[] }
  | { kind: "table"; align: readonly TableAlign[]; header: string[]; rows: string[][] }
  | { kind: "rule" };

/**
 * A code fence; the first word of its info string (```ts, ```mermaid) is the language, and the rest (```mock mobile)
 * is extra detail for it.
 */
const FENCE = /^ {0,3}(```|~~~)[ \t]*([^\s`]*)[ \t]*([^`]*?)[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const LIST_ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])(?:[ \t]+|$)/;
/** A table's second line: `---`, `:--`, `--:` or `:-:` per column, split by pipes. */
const TABLE_DELIMITER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** A table row's cells: split on pipes that aren't escaped or inside a code span, outer pipes dropped. */
function tableCells(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  const row = line.trim().replace(/^\|/, "");
  for (let i = 0; i < row.length; i++) {
    const char = row[i];
    if (char === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (char === "`") {
      inCode = !inCode;
      cell += char;
    } else if (char === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  if (cell.trim() !== "" || !row.endsWith("|")) cells.push(cell.trim());
  return cells;
}

/** Whether `lines[i]` is a table's header row: it has a pipe, and the line under it is a delimiter row. */
function startsTable(lines: readonly string[], i: number): boolean {
  const delimiter = lines[i + 1] ?? "";
  if (!(lines[i] ?? "").includes("|") || !TABLE_DELIMITER.test(delimiter)) return false;
  // A lone `---` under text would be a rule; a table needs a pipe in the delimiter row too.
  return delimiter.includes("|") && tableCells(delimiter).length === tableCells(lines[i] ?? "").length;
}

function columnAlign(cell: string): TableAlign {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  return left ? "left" : undefined;
}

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
 * ``` fences, `---` rules and pipe tables. HTML isn't understood and stays plain text; nothing is ever rendered as HTML.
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
      const lang = fence[2]?.toLowerCase();
      const meta = fence[3];
      const text = code.join("\n");
      blocks.push(lang ? { kind: "code", text, lang, ...(meta ? { meta } : {}) } : { kind: "code", text });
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

    if (startsTable(lines, i)) {
      flush();
      const header = tableCells(line);
      const align = tableCells(lines[i + 1] ?? "").map(columnAlign);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && (lines[i] ?? "").trim() !== "" && !startsBlock(lines[i] ?? ""); i++) {
        const cells = tableCells(lines[i] ?? "");
        rows.push(header.map((_, column) => cells[column] ?? ""));
      }
      blocks.push({ kind: "table", align, header, rows });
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

/** Characters a backslash makes literal, as in CommonMark: `\*` is a star, not emphasis. */
const ESCAPABLE = /^[!-/:-@[-`{-~]$/;
/** Text that may run onto the next line but not past a blank one. */
const SPAN = String.raw`((?:[^\n]|\n(?!\n))+?)`;

/** Inline styles other than code spans, each tried where its opening character appears. */
const INLINE_STYLES: readonly { open: string; pattern: RegExp; tag: "strong" | "em" | "del"; wordEdge?: boolean }[] = [
  { open: "*", pattern: new RegExp(String.raw`\*\*(?=\S)${SPAN}(?<=\S)\*\*`, "y"), tag: "strong" },
  { open: "*", pattern: new RegExp(String.raw`\*(?=[^\s*])${SPAN}(?<=[^\s*])\*(?!\*)`, "y"), tag: "em" },
  {
    open: "_",
    pattern: new RegExp(String.raw`__(?=\S)${SPAN}(?<=\S)__(?![\p{L}\p{N}_])`, "yu"),
    tag: "strong",
    wordEdge: true,
  },
  {
    open: "_",
    pattern: new RegExp(String.raw`_(?=[^\s_])${SPAN}(?<=[^\s_])_(?![\p{L}\p{N}_])`, "yu"),
    tag: "em",
    wordEdge: true,
  },
  { open: "~", pattern: new RegExp(String.raw`~~(?=\S)${SPAN}(?<=\S)~~`, "y"), tag: "del" },
];
const LINK = /\[((?:[^\]\n\\]|\\.)+)\]\(<?([^)\s>]*)>?(?:\s+"[^"]*")?\)/y;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Where the code span opened by the backtick run at `start` ends, or undefined when nothing closes it. */
function codeSpanAt(text: string, start: number): { code: string; end: number } | undefined {
  let run = 0;
  while (text[start + run] === "`") run++;
  const fence = "`".repeat(run);
  let from = start + run;
  while (from < text.length) {
    const close = text.indexOf(fence, from);
    if (close < 0) return undefined;
    let after = close + run;
    if (text[after] !== "`") {
      let code = text.slice(start + run, close).replace(/\n/g, " ");
      // One space on both sides is padding, so a span can start or end with a backtick: "`` `a` ``".
      if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") code = code.slice(1, -1);
      return { code, end: after };
    }
    while (text[after] === "`") after++;
    from = after;
  }
  return undefined;
}

/**
 * Inline Markdown as React nodes: `code`, **bold**, *italic*, ~~struck~~, [links](url) and backslash escapes. Code
 * spans win over everything else, so `a*b` in backticks stays literal; emphasis needs text right inside its markers,
 * so `2 * 3 * 4` stays as typed, and `snake_case_names` aren't italicised. A link shows its text with the address as
 * a tooltip but isn't followed, so nothing in a model's reply can navigate the app. Never renders HTML from the text.
 */
export function renderInline(text: string, keyPrefix = ""): ReactNode[] {
  const nodes: ReactNode[] = [];
  let plain = "";
  const push = (node: ReactNode) => {
    if (plain !== "") nodes.push(plain);
    plain = "";
    nodes.push(node);
  };
  let i = 0;
  while (i < text.length) {
    const char = text[i] ?? "";
    const key = `${keyPrefix}${i}`;
    if (char === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (char === "`") {
      const span = codeSpanAt(text, i);
      if (span) {
        push(<code key={key}>{span.code}</code>);
        i = span.end;
      } else {
        // An unclosed run of backticks is text, all of it.
        while (text[i] === "`") plain += text[i++];
      }
      continue;
    }
    if (char === "[") {
      LINK.lastIndex = i;
      const link = LINK.exec(text);
      if (link) {
        push(
          <span key={key} className="md-link" title={link[2]}>
            {renderInline(link[1] ?? "", `${key}-`)}
          </span>,
        );
        i += link[0].length;
        continue;
      }
    }
    const style = INLINE_STYLES.find(({ open, pattern, wordEdge }) => {
      if (open !== char || (wordEdge && i > 0 && WORD_CHAR.test(text[i - 1] ?? ""))) return false;
      pattern.lastIndex = i;
      return pattern.test(text);
    });
    if (style) {
      style.pattern.lastIndex = i;
      const match = style.pattern.exec(text);
      if (match) {
        const Tag = style.tag;
        push(<Tag key={key}>{renderInline(match[1] ?? "", `${key}-`)}</Tag>);
        i += match[0].length;
        continue;
      }
    }
    plain += char;
    i++;
  }
  if (plain !== "") nodes.push(plain);
  return nodes;
}

/** How code blocks in rendered Markdown are laid out. */
interface RenderOptions {
  /** Reflow fenced code with Prettier where its language allows (see `CodeBlock`). */
  reflowCode?: boolean;
}

function renderBlocks(blocks: readonly MarkdownBlock[], keyPrefix: string, options: RenderOptions = {}): ReactNode[] {
  return blocks.map((block, i) => {
    const key = `${keyPrefix}${block.kind}-${i}`;
    switch (block.kind) {
      case "code":
        if (block.lang === "mermaid") return <MermaidDiagram key={key} source={block.text} />;
        if (block.lang === "mock") return <ScreenMock key={key} source={block.text} meta={block.meta} />;
        return <CodeBlock key={key} code={block.text} lang={block.lang} reflow={options.reflowCode} />;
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
            {renderBlocks(block.blocks, `${key}-`, options)}
          </blockquote>
        );
      case "rule":
        return <hr key={key} className="md-rule" />;
      case "table":
        return (
          <div key={key} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {block.header.map((cell, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: columns are fixed once written; their position is their identity.
                    <th key={j} style={{ textAlign: block.align[j] }}>
                      {renderInline(cell)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows are fixed once written and may repeat, so their position is part of their identity.
                  <tr key={r}>
                    {row.map((cell, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: columns are fixed once written; their position is their identity.
                      <td key={j} style={{ textAlign: block.align[j] }}>
                        {renderInline(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "list": {
        const items = block.items.map((item, j) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed once written and may repeat an entry, so its position is part of its identity.
          <li key={`${j}-${item.text}`}>
            {renderInline(item.text)}
            {renderBlocks(item.children, `${key}-${j}-`, options)}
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

/**
 * Model-written Markdown (a chat reply, the spec, a note) rendered with `parseBlocks` and `renderInline`. Put it in a
 * `.markdown` box (or `.chat-reply-text`) so its blocks are spaced. Fenced code is tidied and highlighted; with
 * `reflowCode` it is also laid out by Prettier where its language allows.
 */
export function Markdown({ text, reflowCode = false }: { text: string; reflowCode?: boolean }) {
  return <>{renderBlocks(parseBlocks(text), "", { reflowCode })}</>;
}

/**
 * Model-written text that is usually one line but may hold blocks (a fenced snippet, a second paragraph, a list):
 * inline Markdown in a span when it is a single paragraph, otherwise the blocks in a `.markdown` box. For quiz
 * prompts and choices and manual-test steps, where a model sometimes puts a code block.
 */
export function RichText({ text, reflowCode = false }: { text: string; reflowCode?: boolean }) {
  const blocks = parseBlocks(text);
  const only = blocks[0];
  if (blocks.length === 1 && only?.kind === "paragraph")
    return <span className="rich-inline">{renderInline(only.text)}</span>;
  return <div className="markdown rich-blocks">{renderBlocks(blocks, "", { reflowCode })}</div>;
}

/**
 * One line of model-written text (a title, a label, a list entry) with its inline Markdown rendered: `code`,
 * **bold**, *italic*. For places where a block (a paragraph, a list) can't go, such as inside a label or a button.
 */
export function InlineMarkdown({ text }: { text: string }) {
  return <>{renderInline(text)}</>;
}
