import { t } from "@larkcode/i18n";
import { useContext, useEffect, useMemo, useState } from "react";
import { type CodeFormatOptions, formatCode, guessLanguage, mayReformat, tidyCode } from "./code-format.js";
import { type CodeToken, languageFromShebang } from "./highlight.js";
import { SessionContext } from "./session-context.js";
import { wrapIndent } from "./wrap-indent.js";

interface Props extends CodeFormatOptions {
  code: string;
  /** The language from a fence (```ts) or a file extension; guessed from the code when unset. */
  lang?: string | undefined;
  /** Number the lines in a gutter (the numbers aren't part of the text, so copying takes the code alone). */
  numbered?: boolean;
  /** Reflow the code with Prettier where the language allows. Off, the code is only tidied (see `tidyCode`). */
  reflow?: boolean;
  className?: string;
}

/**
 * A block of model-written code, laid out and highlighted: tidied at once, then reflowed (when `reflow` is set) and
 * coloured as those finish. Works outside a session too (no colours then).
 */
export function CodeBlock({ code, lang, numbered = false, reflow = false, keepLines, className = "md-code" }: Props) {
  const tidy = useMemo(() => tidyCode(code, lang, { keepLines }), [code, lang, keepLines]);
  const formatted = useFormatted(code, tidy, lang, reflow, keepLines);
  const language = lang ?? guessLanguage(formatted) ?? languageFromShebang(formatted);
  const tokens = useCodeTokens(formatted, language);
  const lines = formatted.split("\n");

  return (
    <pre className={`${className} code-block${numbered ? " is-numbered" : ""}`} data-lang={language}>
      <code>
        {lines.map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line's position is its identity.
          <span key={i} className="code-line" style={wrapIndent(line)}>
            {tokens?.[i]
              ? tokens[i].map((token, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a token's position in its line is its identity.
                  <Token key={j} token={token} />
                ))
              : line}
            {i < lines.length - 1 ? "\n" : null}
          </span>
        ))}
      </code>
    </pre>
  );
}

function Token({ token }: { token: CodeToken }) {
  if (!token.color && !token.isItalic && !token.isBold) return <>{token.content}</>;
  return (
    <span
      style={{
        color: token.color,
        fontStyle: token.isItalic ? "italic" : undefined,
        fontWeight: token.isBold ? 600 : undefined,
      }}
    >
      {token.content}
    </span>
  );
}

/** The tidied code, swapped for Prettier's layout of `code` once that is ready. */
function useFormatted(
  code: string,
  tidy: string,
  lang: string | undefined,
  reflow: boolean,
  keepLines: boolean | undefined,
): string {
  const [result, setResult] = useState<{ from: string; text: string } | undefined>(undefined);
  const active = reflow && mayReformat(tidy, lang, { keepLines });
  useEffect(() => {
    if (!active) return;
    let isCurrent = true;
    void formatCode(code, lang, { keepLines }).then((text) => {
      if (isCurrent) setResult({ from: code, text });
    });
    return () => {
      isCurrent = false;
    };
  }, [active, code, lang, keepLines]);
  return active && result?.from === code ? result.text : tidy;
}

/** Highlighted tokens per line, when there is a highlighter and the language is known. */
function useCodeTokens(code: string, lang: string | undefined): CodeToken[][] | undefined {
  const session = useContext(SessionContext);
  const highlighter = session?.highlighter;
  const scheme = session?.scheme ?? "light";
  const [result, setResult] = useState<{ key: string; tokens: CodeToken[][] } | undefined>(undefined);
  const key = `${scheme}\0${lang ?? ""}\0${code}`;
  useEffect(() => {
    if (!highlighter || !lang) return;
    let isCurrent = true;
    highlighter.tokenize(code, `snippet.${lang}`, scheme).then(
      (tokens) => {
        if (isCurrent) setResult({ key, tokens });
      },
      // Colours are decoration: the code still shows as plain text.
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [highlighter, code, lang, scheme, key]);
  return result?.key === key ? result.tokens : undefined;
}
