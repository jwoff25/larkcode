import { useEffect, useMemo, useState } from "react";
import { type DiffRow, oldSideOf } from "./diff-rows.js";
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

/**
 * Highlighted tokens for a diff's removed lines, by old line number, so they are coloured like the rest. They come from
 * the old side's rows alone (the whole old file isn't at hand), which colours all but code split across hunks.
 */
export function useRemovedTokens(rows: readonly DiffRow[], file: string): ReadonlyMap<number, CodeToken[]> | undefined {
  const side = useMemo(() => oldSideOf(rows), [rows]);
  const tokens = useTokens(side.lines.length > 0 ? side.text : null, file);
  return useMemo(
    () => (tokens ? new Map(side.lines.map((line, i): [number, CodeToken[]] => [line, tokens[i] ?? []])) : undefined),
    [tokens, side],
  );
}
