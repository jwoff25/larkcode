import { useEffect, useState } from "react";
import type { CodeToken } from "./highlight.js";
import { useSessionContext } from "./session-context.js";

/**
 * Highlighted tokens for each line of `content`, or undefined until they are ready (or when there is no highlighter
 * or no content). Highlighting runs outside React, so this syncs with it in an effect.
 */
export function useTokens(content: string | null, file: string): CodeToken[][] | undefined {
  const { highlighter, scheme } = useSessionContext();
  const [result, setResult] = useState<{ key: string; tokens: CodeToken[][] } | undefined>(undefined);
  const key = `${scheme}\0${file}\0${content ?? ""}`;

  useEffect(() => {
    if (!highlighter || content === null) return;
    let isCurrent = true;
    highlighter.tokenize(content, file, scheme).then(
      (tokens) => {
        if (isCurrent) setResult({ key, tokens });
      },
      (err: unknown) => {
        // Highlighting is decoration: the code is still shown as plain text, so log and carry on.
        console.error(`LarkCode: couldn't highlight ${file}`, err);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [highlighter, content, file, scheme, key]);

  return result?.key === key ? result.tokens : undefined;
}
