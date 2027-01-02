import { t } from "@larkcode/i18n";

/** Marks a file the chunk on show creates, so it stands apart from the files it only changes. */
export function NewFileTag() {
  return (
    <span className="new-file-tag" title={t`This chunk creates this file`}>
      {t`new`}
    </span>
  );
}
