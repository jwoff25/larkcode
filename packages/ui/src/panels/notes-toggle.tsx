import { NOTES_MODE_LABELS, NOTES_MODES, useWorkspaceNav } from "../workspace-nav.js";

/** Where the code's notes show: in the code above their lines, in a card beside it, or hidden. */
export function NotesToggle() {
  const { notesMode, setNotesMode } = useWorkspaceNav();
  return (
    <fieldset className="segmented notes-toggle">
      <legend className="notes-toggle-label">Notes</legend>
      {NOTES_MODES.map((mode) => (
        <button key={mode} type="button" aria-pressed={notesMode === mode} onClick={() => setNotesMode(mode)}>
          {NOTES_MODE_LABELS[mode]}
        </button>
      ))}
    </fieldset>
  );
}
