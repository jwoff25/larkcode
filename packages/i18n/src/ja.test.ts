import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAst } from "vitest/node";
import { JAPANESE } from "./ja.js";
import { messageKey } from "./translate.js";

const PACKAGES = join(import.meta.dirname, "../..");
/** The tags that translate a template, and the function that marks a constant's text. See `t`, `rich` and `msg`. */
const TAGS = new Set(["t", "rich", "say"]);
const MARKER = "msg";

/** Every text of LarkCode's that is shown, by where it was first found. */
function textsInSource(): Map<string, string> {
  const texts = new Map<string, string>();
  for (const name of readdirSync(PACKAGES)) {
    if (name === "i18n") continue;
    const source = join(PACKAGES, name, "src");
    for (const file of sourceFiles(source)) {
      const code = readFileSync(file, "utf8");
      for (const text of textsIn(parseAst(code, { lang: file.endsWith("x") ? "tsx" : "ts" })))
        if (text !== "" && !texts.has(text)) texts.set(text, file.slice(PACKAGES.length + 1));
    }
  }
  return texts;
}

function sourceFiles(folder: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(folder, { recursive: true, encoding: "utf8" });
  } catch {
    return []; // A package with no source of its own, such as the Claude Code plugin.
  }
  return entries
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.|test-fixtures|testing/.test(path))
    .map((path) => join(folder, path));
}

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && "type" in value;

function textsIn(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(textsIn);
  if (!isNode(node)) return [];
  const inside = Object.values(node).flatMap(textsIn);
  if (node.type === "TaggedTemplateExpression" && isNamed(node.tag, TAGS)) return [keyOf(node.quasi), ...inside];
  if (node.type === "CallExpression" && isNamed(node.callee, new Set([MARKER]))) {
    const [argument] = node.arguments as Node[];
    if (argument?.type === "Literal") return [String(argument.value), ...inside];
    if (argument?.type === "TemplateLiteral" && (argument.expressions as Node[]).length === 0)
      return [keyOf(argument), ...inside];
    throw new Error(`msg() takes one text written out, so that it can be looked up, not ${argument?.type}`);
  }
  return inside;
}

function isNamed(node: unknown, names: ReadonlySet<string>): boolean {
  return isNode(node) && node.type === "Identifier" && names.has(String(node.name));
}

function keyOf(template: unknown): string {
  const { quasis } = template as { quasis: { value: { cooked: string } }[] };
  return messageKey(quasis.map((part) => part.value.cooked));
}

const placeholders = (text: string): Set<string> => new Set(text.match(/\{\d+\}/g));

describe("the Japanese catalogue", () => {
  const texts = textsInSource();

  it("finds the texts in the source", () => {
    expect(texts.size).toBeGreaterThan(2000);
  });

  it("translates every text LarkCode shows", () => {
    const missing = [...texts]
      .filter(([text]) => JAPANESE[text] === undefined)
      .map(([text, file]) => `${file}: ${text}`);
    expect(missing).toEqual([]);
  });

  it("has no translation of a text that is gone", () => {
    expect(Object.keys(JAPANESE).filter((text) => !texts.has(text))).toEqual([]);
  });

  it("only uses values the text has", () => {
    const wrong = Object.entries(JAPANESE).filter(([text, japanese]) => {
      const known = placeholders(text);
      return [...placeholders(japanese)].some((placeholder) => !known.has(placeholder));
    });
    expect(wrong).toEqual([]);
  });

  it("keeps the elements of a text", () => {
    const tags = (text: string): string[] => (text.match(/<\/?(?:strong|code|em|kbd)>/g) ?? []).sort();
    const wrong = Object.entries(JAPANESE).filter(([text, japanese]) => `${tags(text)}` !== `${tags(japanese)}`);
    expect(wrong).toEqual([]);
  });

  it("keeps the command line's commands and flags in the help", () => {
    const names = (text: string): string[] => text.match(/^ {2,}(?:--)?[a-z][a-z-]+(?= |$)/gm) ?? [];
    const help = Object.entries(JAPANESE).find(([text]) => text.startsWith("LarkCode: build software with an AI"));
    const commands = names(help?.[1] ?? "");
    for (const command of ["  init", "  approve", "  language", "  permissions"]) expect(commands).toContain(command);
    expect(new Set(commands.filter((name) => name.includes("--")))).toEqual(
      new Set(names(help?.[0] ?? "").filter((name) => name.includes("--"))),
    );
  });
});
