/** Marks a file the chunk on show creates, so it stands apart from the files it only changes. */
export function NewFileTag() {
  return (
    <span className="new-file-tag" title="This chunk creates this file">
      new
    </span>
  );
}
