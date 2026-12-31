import { createHighlighterCore, type GrammarState, type HighlighterCore, type ThemedToken } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { type BundledLanguage, bundledLanguages } from "shiki/langs";
import { bundledThemes } from "shiki/themes";

/** One coloured piece of a line. `color` is unset where the theme leaves the text plain. */
export interface CodeToken {
  content: string;
  color?: string;
  isItalic?: boolean;
  isBold?: boolean;
}

/** Colour scheme to highlight for. */
export type ColorScheme = "light" | "dark";

/** Splits code into coloured tokens per line. The UI renders plain text until (and unless) tokens arrive. */
export interface Highlighter {
  tokenize(code: string, file: string, scheme: ColorScheme): Promise<CodeToken[][]>;
}

/** Lines coloured in one go. Colouring runs on the window's main thread, so a long file is done in pieces. */
export const LINES_PER_TASK = 200;

const THEMES = { light: "github-light", dark: "github-dark" } as const;

/**
 * Extensions and fence names whose Shiki language differs from the name itself. Every other name Shiki knows, its
 * language ids and their aliases (`cs`, `js`, `yml`, `zsh`...), is looked up as is, so any of its 200+ languages
 * colours without being listed here. Unknown names show as plain text.
 */
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, BundledLanguage>> = {
  cjs: "javascript",
  mjs: "javascript",
  cts: "typescript",
  mts: "typescript",
  h: "c",
  cc: "cpp",
  cxx: "cpp",
  hh: "cpp",
  hxx: "cpp",
  hpp: "cpp",
  ino: "cpp",
  htm: "html",
  xhtml: "html",
  kt: "kotlin",
  md: "markdown",
  py: "python",
  pyi: "python",
  pyw: "python",
  rb: "ruby",
  rs: "rust",
  sh: "shellscript",
  yml: "yaml",
  golang: "go",
  ex: "elixir",
  exs: "elixir",
  sol: "solidity",
  pl: "perl",
  pm: "perl",
  m: "objective-c",
  mm: "objective-cpp",
  gradle: "groovy",
  cfg: "ini",
  conf: "ini",
  env: "dotenv",
  fsx: "fsharp",
  fsi: "fsharp",
  ml: "ocaml",
  mli: "ocaml",
  hrl: "erlang",
  cr: "crystal",
  sv: "system-verilog",
  svh: "system-verilog",
  bib: "bibtex",
  svg: "xml",
  plist: "xml",
  xsd: "xml",
  xsl: "xml",
  csproj: "xml",
  props: "xml",
  patch: "diff",
  cshtml: "razor",
  tfvars: "terraform",
  babelrc: "json",
  eslintrc: "json",
  prettierrc: "json",
};

/** Files known by their whole name, with no extension or one that says nothing about their language. */
const LANGUAGE_BY_NAME: Readonly<Record<string, BundledLanguage>> = {
  dockerfile: "docker",
  containerfile: "docker",
  makefile: "make",
  gnumakefile: "make",
  "cmakelists.txt": "cmake",
  gemfile: "ruby",
  rakefile: "ruby",
  podfile: "ruby",
  vagrantfile: "ruby",
  brewfile: "ruby",
  jenkinsfile: "groovy",
  justfile: "just",
  codeowners: "codeowners",
  ".bashrc": "shellscript",
  ".bash_profile": "shellscript",
  ".zshrc": "shellscript",
  ".zprofile": "shellscript",
  ".profile": "shellscript",
  ".env": "dotenv",
  "tsconfig.json": "jsonc",
  "jsconfig.json": "jsonc",
  ".vscode/settings.json": "jsonc",
  "nginx.conf": "nginx",
  "go.mod": "go",
  "go.work": "go",
  commit_editmsg: "git-commit",
  "git-rebase-todo": "git-rebase",
};

/** The programs a `#!` line names, for scripts with no extension (`bin/deploy`). */
const LANGUAGE_BY_INTERPRETER: Readonly<Record<string, BundledLanguage>> = {
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  dash: "shellscript",
  ksh: "shellscript",
  fish: "fish",
  node: "javascript",
  deno: "typescript",
  bun: "typescript",
  "ts-node": "typescript",
  tsx: "typescript",
  python: "python",
  ruby: "ruby",
  perl: "perl",
  php: "php",
  lua: "lua",
  pwsh: "powershell",
  rscript: "r",
  julia: "julia",
  elixir: "elixir",
  awk: "awk",
  make: "make",
};

/**
 * The Shiki language for a project path, or a fence name passed as `snippet.<name>`; undefined when there is none
 * (the file is shown as plain text, unless `code` starts with a `#!` line naming a known program).
 */
export function languageForFile(file: string, code?: string): BundledLanguage | undefined {
  const name = (file.split("/").at(-1) ?? file).toLowerCase();
  const byName = LANGUAGE_BY_NAME[name] ?? LANGUAGE_BY_NAME[file.toLowerCase().split("/").slice(-2).join("/")];
  if (byName) return byName;
  if (/^(?:docker|container)file\./.test(name) || name.endsWith(".dockerfile")) return "docker";
  if (name.startsWith(".env.")) return "dotenv";
  const dot = name.lastIndexOf(".");
  const extension = dot >= 0 ? name.slice(dot + 1) : "";
  const byExtension = LANGUAGE_BY_EXTENSION[extension] ?? (isBundledLanguage(extension) ? extension : undefined);
  // A dotfile's "extension" is its whole name (`.gitignore`), so it counts only when it names a language (`.npmrc` no).
  if (byExtension && (dot > 0 || LANGUAGE_BY_EXTENSION[extension])) return byExtension;
  return code === undefined ? undefined : languageFromShebang(code);
}

/** The language of a script from its `#!` line (`#!/usr/bin/env python3`, `#!/bin/bash -e`), if it names one. */
export function languageFromShebang(code: string): BundledLanguage | undefined {
  const shebang = /^#!\s*(\S+)(?:\s+(?:-\S+\s+)*(\S+))?/.exec(code);
  if (!shebang?.[1]) return undefined;
  const program = shebang[1].endsWith("/env") ? shebang[2] : shebang[1];
  const base = (program?.split("/").at(-1) ?? "").toLowerCase().replace(/[\d.]+$/, "");
  return LANGUAGE_BY_INTERPRETER[base];
}

function isBundledLanguage(id: string): id is BundledLanguage {
  return Object.hasOwn(bundledLanguages, id);
}

/**
 * A Shiki highlighter, created on first use. It uses Shiki's JavaScript regex engine rather than WebAssembly, so the
 * renderer's content security policy needs no `wasm-unsafe-eval`. Themes and languages load on demand, as separate bundles.
 */
export function createShikiHighlighter(): Highlighter {
  let shiki: Promise<HighlighterCore> | undefined;
  const load = () => {
    shiki ??= createHighlighterCore({
      themes: [bundledThemes[THEMES.light], bundledThemes[THEMES.dark]],
      langs: [],
      engine: createJavaScriptRegexEngine(),
    });
    return shiki;
  };
  return {
    async tokenize(code, file, scheme) {
      const lang = languageForFile(file, code);
      if (!lang) return code.split("\n").map((content) => [{ content }]);
      const highlighter = await load();
      await highlighter.loadLanguage(bundledLanguages[lang]);
      const lines: CodeToken[][] = [];
      let grammarState: GrammarState | undefined;
      for (const piece of piecesOf(code)) {
        if (grammarState) await nextTask();
        const tokens = highlighter.codeToTokensBase(piece, { lang, theme: THEMES[scheme], grammarState });
        grammarState = highlighter.getLastGrammarState(tokens);
        for (const line of tokens) lines.push(line.map(toCodeToken));
      }
      return lines;
    },
  };
}

/** Shiki's token as the UI draws it. */
function toCodeToken(token: ThemedToken): CodeToken {
  // Shiki's FontStyle flags: 1 italic, 2 bold.
  const fontStyle = token.fontStyle ?? 0;
  return {
    content: token.content,
    color: token.color,
    isItalic: (fontStyle & 1) !== 0,
    isBold: (fontStyle & 2) !== 0,
  };
}

/** `code` in pieces of at most `LINES_PER_TASK` whole lines. */
function piecesOf(code: string): string[] {
  const lines = code.split("\n");
  const pieces: string[] = [];
  for (let i = 0; i < lines.length; i += LINES_PER_TASK) pieces.push(lines.slice(i, i + LINES_PER_TASK).join("\n"));
  return pieces;
}

/** Resolves in a later task, so the window can draw and take input first. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}
