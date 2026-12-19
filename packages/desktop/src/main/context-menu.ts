/**
 * The right-click menu for the app's text: spelling suggestions on a misspelt word, then Cut, Copy, Paste and Select
 * All (and Look Up on macOS). The menu itself comes from `electron-context-menu`; the spellchecker is Chromium's
 * (the system's on macOS and Windows, Hunspell dictionaries on Linux). Kept free of Electron imports so the options
 * can be tested on their own.
 *
 * Panels with their own right-click menu (the terminal's "Ask LarkCode about this") cancel the click in the page, and
 * then this menu doesn't open.
 */
export interface ContextMenuChoices {
  showLearnSpelling: true;
  showLookUpSelection: true;
  showSearchWithGoogle: false;
  showSelectAll: true;
  showCopyImage: false;
  showCopyLink: true;
  showSaveImageAs: false;
  showInspectElement: boolean;
  labels: { learnSpelling: string };
}

/** What the menu offers. Nothing in it sends the user's text anywhere; Inspect Element only in development. */
export function contextMenuChoices(isPackaged: boolean): ContextMenuChoices {
  return {
    showLearnSpelling: true,
    showLookUpSelection: true,
    // Selected text is often code or project details; don't offer to paste it into a web search.
    showSearchWithGoogle: false,
    showSelectAll: true,
    showCopyImage: false,
    showCopyLink: true,
    showSaveImageAs: false,
    showInspectElement: !isPackaged,
    labels: { learnSpelling: "Add to Dictionary" },
  };
}
