import { createHighlighterCore, type HighlighterCore } from "shiki/core";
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

const THEMES = { light: "github-light", dark: "github-dark" } as const;

/** Extensions whose Shiki language id differs from the extension itself. */
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, BundledLanguage>> = {
  cjs: "javascript",
  mjs: "javascript",
  cts: "typescript",
  mts: "typescript",
  h: "c",
  hpp: "cpp",
  htm: "html",
  kt: "kotlin",
  md: "markdown",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "shellscript",
  yml: "yaml",
};

/** The Shiki language for a project path, or undefined when there is none (the file is shown as plain text). */
export function languageForFile(file: string): BundledLanguage | undefined {
  const name = file.split("/").at(-1) ?? file;
  if (name === "Dockerfile") return "docker";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const extension = name.slice(dot + 1).toLowerCase();
  const mapped = LANGUAGE_BY_EXTENSION[extension];
  if (mapped) return mapped;
  return isBundledLanguage(extension) ? extension : undefined;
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
      const lang = languageForFile(file);
      if (!lang) return code.split("\n").map((content) => [{ content }]);
      const highlighter = await load();
      await highlighter.loadLanguage(bundledLanguages[lang]);
      return highlighter.codeToTokensBase(code, { lang, theme: THEMES[scheme] }).map((line) =>
        line.map((token) => ({
          content: token.content,
          color: token.color,
          // Shiki's FontStyle flags: 1 italic, 2 bold.
          isItalic: ((token.fontStyle ?? 0) & 1) !== 0,
          isBold: ((token.fontStyle ?? 0) & 2) !== 0,
        })),
      );
    },
  };
}
