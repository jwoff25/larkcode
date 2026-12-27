import { useMemo } from "react";
import { parseDiffRows } from "./diff-rows.js";
import { TokenText } from "./token-text.js";
import { useRemovedTokens, useTokens } from "./use-tokens.js";
import { wrapIndent } from "./wrap-indent.js";

/**
 * One file's unified diff as a block, its lines coloured in the file's language and tinted where they are added or
 * removed. Only the diff is at hand, so each side is highlighted from its own rows.
 */
export function PatchView({ file, patch }: { file: string; patch: string }) {
  const rows = useMemo(() => parseDiffRows(patch), [patch]);
  const newSide = useMemo(() => rows.filter((row) => row.kind === "context" || row.kind === "added"), [rows]);
  const newTokens = useTokens(newSide.length > 0 ? newSide.map((row) => row.text).join("\n") : null, file);
  const removedTokens = useRemovedTokens(rows, file);
  // Without hunks (a binary file, or a patch with only headers), show it as written.
  if (!rows.some((row) => row.kind !== "hunk")) return <pre className="patch">{patch.trimEnd()}</pre>;

  let newIndex = 0;
  return (
    <pre className="patch" data-file={file}>
      <code>
        {rows.map((row, i) => {
          const tokens =
            row.kind === "removed"
              ? removedTokens?.get(row.oldLine)
              : row.kind === "hunk"
                ? undefined
                : newTokens?.[newIndex++];
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row's position in the patch is its identity.
            <span key={i} className={`patch-line patch-${row.kind}`} style={wrapIndent(row.text)}>
              {row.kind === "hunk" ? (
                row.text
              ) : (
                <>
                  {MARKERS[row.kind]}
                  <TokenText text={row.text} tokens={tokens} />
                </>
              )}
              {"\n"}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

const MARKERS = { added: "+", removed: "-", context: " " } as const;
