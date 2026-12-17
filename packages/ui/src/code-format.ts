/**
 * Lays out code a model wrote (a quiz snippet, a command in a manual test, a fenced block in a note) so it reads like
 * a well-formatted source file: consistent indents, one statement per line, spaces where they belong.
 *
 * `tidyCode` is synchronous and safe for any language: it never changes what the code says, only its whitespace.
 * `formatCode` goes further for the languages Prettier knows (JavaScript, TypeScript, JSON, CSS, HTML, YAML,
 * GraphQL): it reflows the code, loading Prettier on first use. Both can keep the line count unchanged, for code
 * whose lines are referred to by number (a quiz question that asks "which line holds the bug?").
 */

export interface CodeFormatOptions {
  /**
   * Keep every line where it is, so line numbers in the surrounding text stay right. Indents and spacing inside a line
   * may still change; a one-line snippet may still be spread over several lines, since there are no lines to refer to.
   */
  keepLines?: boolean;
}

/** Spaces a tab becomes. */
const TAB = "    ";
/** Indent unit for code that came with none. */
const INDENT = "  ";

/** Languages whose structure is marked by brackets, so a flat snippet can be re-indented from them. */
const BRACE_LANGUAGES = new Set([
  "c",
  "cpp",
  "csharp",
  "cs",
  "css",
  "dart",
  "go",
  "java",
  "javascript",
  "js",
  "json",
  "jsonc",
  "jsx",
  "kotlin",
  "kt",
  "less",
  "php",
  "rust",
  "rs",
  "scala",
  "scss",
  "swift",
  "ts",
  "tsx",
  "typescript",
]);

/** Shell languages, whose long commands are wrapped with a backslash at the end of each line but the last. */
const SHELL_LANGUAGES = new Set(["bash", "sh", "shell", "shellscript", "zsh", "console"]);
/** Where a long shell command is wrapped. */
const SHELL_WIDTH = 72;
/** How long the first line of a wrapped shell command may grow before its options go one per line. */
const SHELL_HEAD_WIDTH = 40;

/** Prettier's parser and plugins for a language, by the names a fence or a file extension uses. */
const PRETTIER_LANGUAGES: Readonly<Record<string, { parser: string; plugins: readonly PrettierPlugin[] }>> = {
  javascript: { parser: "babel", plugins: ["babel", "estree"] },
  js: { parser: "babel", plugins: ["babel", "estree"] },
  jsx: { parser: "babel", plugins: ["babel", "estree"] },
  mjs: { parser: "babel", plugins: ["babel", "estree"] },
  cjs: { parser: "babel", plugins: ["babel", "estree"] },
  typescript: { parser: "typescript", plugins: ["typescript", "estree"] },
  ts: { parser: "typescript", plugins: ["typescript", "estree"] },
  tsx: { parser: "typescript", plugins: ["typescript", "estree"] },
  mts: { parser: "typescript", plugins: ["typescript", "estree"] },
  cts: { parser: "typescript", plugins: ["typescript", "estree"] },
  json: { parser: "json", plugins: ["babel", "estree"] },
  jsonc: { parser: "json", plugins: ["babel", "estree"] },
  css: { parser: "css", plugins: ["postcss"] },
  scss: { parser: "scss", plugins: ["postcss"] },
  less: { parser: "less", plugins: ["postcss"] },
  html: { parser: "html", plugins: ["html"] },
  yaml: { parser: "yaml", plugins: ["yaml"] },
  yml: { parser: "yaml", plugins: ["yaml"] },
  graphql: { parser: "graphql", plugins: ["graphql"] },
  gql: { parser: "graphql", plugins: ["graphql"] },
};

type PrettierPlugin = "babel" | "estree" | "typescript" | "postcss" | "html" | "yaml" | "graphql";

/** The language named by a fence's info string or a file extension, lower-cased; undefined when there is none. */
export function normaliseLanguage(lang: string | undefined): string | undefined {
  const id = lang?.trim().toLowerCase();
  return id === "" ? undefined : id;
}

/**
 * The code with its whitespace put right, without changing what it says: line endings and tabs made uniform,
 * trailing spaces and blank lines at either end dropped, the indent every line shares removed, a JSON value laid
 * out over lines, and a snippet that lost all its indents (common when a model writes code into a JSON string)
 * re-indented from its brackets.
 */
export function tidyCode(code: string, lang?: string, options: CodeFormatOptions = {}): string {
  const language = normaliseLanguage(lang);
  const lines = whitespaceTidied(code, options);
  const text = lines.join("\n");
  const json = (!options.keepLines || lines.length === 1) && prettyJson(text, language);
  if (json) return json;
  if (isFlat(lines) && (language === undefined ? looksBraced(text) : BRACE_LANGUAGES.has(language))) {
    return reindent(lines).join("\n");
  }
  if (!options.keepLines && language !== undefined && SHELL_LANGUAGES.has(language)) return wrapShell(lines).join("\n");
  return text;
}

/** Line endings, tabs, trailing spaces, blank lines and the shared indent put right; nothing else touched. */
function whitespaceTidied(code: string, options: CodeFormatOptions): string[] {
  let lines = code
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => expandTabs(line).replace(/\s+$/, ""));
  // Blank lines at the end never shift a line's number; those at the start and in the middle would.
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  if (!options.keepLines) {
    while (lines.length > 0 && lines[0] === "") lines.shift();
    lines = collapseBlankRuns(lines);
  }
  return dedent(lines);
}

/**
 * `tidyCode`, then Prettier for the languages it knows, matching the snippet's own quotes and semicolons. Falls back
 * to the tidied code when Prettier can't parse the snippet (a fragment, a deliberate bug) or the language isn't one
 * it knows. With `keepLines`, only a one-line snippet is reflowed.
 */
export async function formatCode(code: string, lang?: string, options: CodeFormatOptions = {}): Promise<string> {
  const tidy = tidyCode(code, lang, options);
  const language = normaliseLanguage(lang) ?? guessLanguage(tidy);
  const prettier = language === undefined ? undefined : PRETTIER_LANGUAGES[language];
  if (!prettier) return tidy;
  if (options.keepLines && tidy.includes("\n")) return tidy;
  try {
    // Prettier gets the code as written (only its whitespace tidied): it keeps an object on one line when it was
    // written on one and fits, which the fully spread-out JSON from `tidyCode` would stop it doing.
    const source = whitespaceTidied(code, options).join("\n");
    const formatted = await runPrettier(source, prettier.parser, prettier.plugins);
    return formatted.replace(/\n+$/, "");
  } catch {
    return tidy;
  }
}

/** Whether `formatCode` might change the tidied code, so a caller can skip the async work when it won't. */
export function mayReformat(code: string, lang?: string, options: CodeFormatOptions = {}): boolean {
  const language = normaliseLanguage(lang) ?? guessLanguage(code);
  if (language === undefined || !PRETTIER_LANGUAGES[language]) return false;
  return !(options.keepLines && code.includes("\n"));
}

/**
 * A language for an unlabelled snippet when its shape gives it away (JSON, or JavaScript-like code); undefined
 * otherwise, so it is only tidied.
 */
export function guessLanguage(code: string): string | undefined {
  const text = code.trim();
  if (/^[[{]/.test(text) && isJson(text)) return "json";
  if (/^(?:import |export |const |let |function |class |interface |type \w+ =|async function )/m.test(text)) {
    return /:\s*(?:string|number|boolean|void)\b|\binterface\s|\btype \w+ =/.test(text) ? "typescript" : "javascript";
  }
  return undefined;
}

let prettierLoad: Promise<typeof import("prettier/standalone")> | undefined;
const pluginLoads = new Map<PrettierPlugin, Promise<unknown>>();

function loadPlugin(name: PrettierPlugin): Promise<unknown> {
  let load = pluginLoads.get(name);
  if (!load) {
    // Each plugin is its own bundle, loaded only when code in its language first needs formatting.
    switch (name) {
      case "babel":
        load = import("prettier/plugins/babel");
        break;
      case "estree":
        load = import("prettier/plugins/estree");
        break;
      case "typescript":
        load = import("prettier/plugins/typescript");
        break;
      case "postcss":
        load = import("prettier/plugins/postcss");
        break;
      case "html":
        load = import("prettier/plugins/html");
        break;
      case "yaml":
        load = import("prettier/plugins/yaml");
        break;
      case "graphql":
        load = import("prettier/plugins/graphql");
        break;
    }
    pluginLoads.set(name, load);
  }
  return load;
}

async function runPrettier(code: string, parser: string, pluginNames: readonly PrettierPlugin[]): Promise<string> {
  prettierLoad ??= import("prettier/standalone");
  const [prettier, ...plugins] = await Promise.all([prettierLoad, ...pluginNames.map(loadPlugin)]);
  return prettier.format(code, {
    parser,
    // biome-ignore lint/suspicious/noExplicitAny: Prettier's plugin modules are typed loosely; they are passed through as is.
    plugins: plugins as any[],
    printWidth: 80,
    tabWidth: 2,
    singleQuote: prefersSingleQuotes(code),
    semi: parser === "babel" || parser === "typescript" ? usesSemicolons(code) : true,
  });
}

/** True when the snippet quotes strings with ' more often than ", so Prettier keeps its style. */
function prefersSingleQuotes(code: string): boolean {
  const single = code.match(/'/g)?.length ?? 0;
  const double = code.match(/"/g)?.length ?? 0;
  return single > double;
}

/** True unless the snippet clearly does without semicolons (several statements, none ending in one). */
function usesSemicolons(code: string): boolean {
  if (code.includes(";")) return true;
  return code.split("\n").filter((line) => line.trim() !== "").length < 2;
}

function expandTabs(line: string): string {
  const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
  return indent.replace(/\t/g, TAB) + line.slice(indent.length);
}

/** At most one blank line in a row. */
function collapseBlankRuns(lines: readonly string[]): string[] {
  return lines.filter((line, i) => line !== "" || lines[i - 1] !== "");
}

function indentWidth(line: string): number {
  return line.length - line.trimStart().length;
}

/** The lines without the indent they all share (blank lines don't count). */
function dedent(lines: readonly string[]): string[] {
  const widths = lines.filter((line) => line !== "").map(indentWidth);
  const shared = widths.length === 0 ? 0 : Math.min(...widths);
  return shared === 0 ? [...lines] : lines.map((line) => line.slice(shared));
}

/** True when no line is indented although the code nests: its indents were lost. */
function isFlat(lines: readonly string[]): boolean {
  const filled = lines.filter((line) => line !== "");
  return filled.length > 2 && filled.every((line) => indentWidth(line) === 0) && depths(filled).some((d) => d > 0);
}

/** True when the snippet opens a block with { and later closes it, as C-like languages do. */
function looksBraced(text: string): boolean {
  return /\{\s*$/m.test(text) && /^\s*\}/m.test(text);
}

/** Each line's nesting depth from the brackets before it, ignoring brackets in strings and line comments. */
function depths(lines: readonly string[]): number[] {
  let depth = 0;
  return lines.map((line) => {
    const { opens, leadingCloses, closes } = bracketCounts(line);
    const own = Math.max(0, depth - leadingCloses);
    depth = Math.max(0, depth + opens - closes);
    return own;
  });
}

function reindent(lines: readonly string[]): string[] {
  const levels = depths(lines);
  return lines.map((line, i) => (line === "" ? "" : INDENT.repeat(levels[i] ?? 0) + line));
}

function bracketCounts(line: string): { opens: number; closes: number; leadingCloses: number } {
  let opens = 0;
  let closes = 0;
  let leadingCloses = 0;
  let seenOther = false;
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const char = line[i] ?? "";
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      seenOther = true;
    } else if (char === "/" && line[i + 1] === "/") break;
    else if (char === "{" || char === "(" || char === "[") {
      opens++;
      seenOther = true;
    } else if (char === "}" || char === ")" || char === "]") {
      closes++;
      if (!seenOther) leadingCloses++;
    } else if (char.trim() !== "") seenOther = true;
  }
  return { opens, closes, leadingCloses };
}

/**
 * Long shell commands wrapped with `\\` continuations: before each option (`-X`, `--header`) and before `&&`, `||`
 * and `|`, one per line after the command and its first short options. Quoted text is never split; lines already
 * continued are left.
 */
function wrapShell(lines: readonly string[]): string[] {
  return lines.flatMap((line, i) => {
    if (line.length <= SHELL_WIDTH || line.endsWith("\\") || lines[i - 1]?.endsWith("\\")) return [line];
    const indent = line.slice(0, indentWidth(line));
    const pieces = shellPieces(line.trimStart());
    if (pieces.length < 2) return [line];
    // The command keeps its first short options (`curl -X POST url`); after that, one option per line.
    let head = pieces[0] ?? "";
    let next = 1;
    for (; next < pieces.length && head.length + 1 + (pieces[next] ?? "").length <= SHELL_HEAD_WIDTH; next++) {
      head += ` ${pieces[next]}`;
    }
    const wrapped = [head, ...pieces.slice(next)];
    if (wrapped.length < 2) return [line];
    return wrapped.map((part, j) => `${j === 0 ? indent : `${indent}  `}${part}${j < wrapped.length - 1 ? " \\" : ""}`);
  });
}

/** A command split, outside quotes, before every option and every `&&`, `||` or `|`. */
function shellPieces(command: string): string[] {
  const pieces: string[] = [];
  let piece = "";
  let quote: string | undefined;
  for (let i = 0; i < command.length; i++) {
    const char = command[i] ?? "";
    if (quote) {
      if (char === "\\" && quote === '"') piece += char + (command[++i] ?? "");
      else {
        if (char === quote) quote = undefined;
        piece += char;
      }
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    const rest = command.slice(i);
    if (char === " " && /^ +(?:-{1,2}[A-Za-z]|&&|\|\|?)/.test(rest) && piece.trim() !== "") {
      pieces.push(piece.trim());
      piece = "";
      continue;
    }
    piece += char;
  }
  if (piece.trim() !== "") pieces.push(piece.trim());
  return pieces;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** A JSON object or array laid out with two-space indents, or undefined when the text isn't one. */
function prettyJson(text: string, language: string | undefined): string | undefined {
  if (language !== undefined && language !== "json" && language !== "jsonc") return undefined;
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    const pretty = JSON.stringify(value, null, 2);
    // Small values read best on one line when that is how they were written.
    return pretty.length <= 60 && !trimmed.includes("\n") ? trimmed : pretty;
  } catch {
    return undefined;
  }
}
