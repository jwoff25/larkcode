import { t } from "@larkcode/i18n";
import { useMemo } from "react";
import { summaryParts } from "../summary-diff.js";

/**
 * What a file is for and what its code does, in plain language, above its code. With `before` (the summary as it read
 * before the chunk), the words the chunk changed are in red. `note` is a short remark beside the title.
 */
export function FileSummaryCard({
  file,
  summary,
  before,
  note,
}: {
  file: string;
  summary: string;
  before?: string | null;
  note?: string;
}) {
  const parts = useMemo(
    () => (before ? summaryParts(before, summary) : [{ text: summary, isChanged: false }]),
    [before, summary],
  );
  const hasChanges = parts.some((part) => part.isChanged);
  return (
    <section className="file-summary" aria-label={t`About ${file}`}>
      <p className="file-summary-title">
        {t`About this file`}
        {note ? <span className="muted">{note}</span> : null}
        {hasChanges ? <span className="file-summary-legend">{t`Red: changed by this chunk`}</span> : null}
      </p>
      <p className="file-summary-text">
        {parts.map((part, i) =>
          part.isChanged ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts are only ever replaced together.
            <mark key={i}>{part.text}</mark>
          ) : (
            part.text
          ),
        )}
      </p>
    </section>
  );
}
