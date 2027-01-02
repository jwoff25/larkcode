import { type Message, msg } from "@larkcode/i18n";
import { createContext, useCallback, useContext, useState } from "react";
import type { DockPanelId } from "./layout-presets.js";

/** Where a chunk's notes show: as cards in the code above the lines they explain, in a card beside it, or not at all. */
export type NotesMode = "inline" | "beside" | "hidden";
export const NOTES_MODES: readonly NotesMode[] = ["inline", "beside", "hidden"];
export const NOTES_MODE_LABELS: Readonly<Record<NotesMode, Message>> = {
  inline: msg("In the code"),
  beside: msg("Beside"),
  hidden: msg("Hidden"),
};

/** Where the window remembers how the user likes to read notes. */
export const NOTES_MODE_STORAGE_KEY = "larkcode.notesMode";

/** Which design the Plan panel shows: the High Level Design or the Low Level Design with its chunks. */
export type PlanView = "hld" | "lld";

/** Moving around the workspace from anywhere in it: the stage bar, a panel's links. */
export interface WorkspaceNav {
  notesMode: NotesMode;
  setNotesMode(mode: NotesMode): void;
  planView: PlanView;
  setPlanView(view: PlanView): void;
  /** Brings a panel to the front, and with `planView` picks the design the Plan panel shows. */
  show(panel: DockPanelId, planView?: PlanView): void;
}

const NO_NAV: WorkspaceNav = {
  notesMode: "inline",
  setNotesMode: () => {},
  planView: "lld",
  setPlanView: () => {},
  show: () => {},
};

export const WorkspaceNavContext = createContext<WorkspaceNav>(NO_NAV);

export function useWorkspaceNav(): WorkspaceNav {
  return useContext(WorkspaceNavContext);
}

function readNotesMode(): NotesMode {
  try {
    const saved = localStorage.getItem(NOTES_MODE_STORAGE_KEY);
    return NOTES_MODES.find((mode) => mode === saved) ?? "inline";
  } catch {
    return "inline";
  }
}

/** The notes mode, remembered by the window. */
export function useNotesMode(): [NotesMode, (mode: NotesMode) => void] {
  const [mode, setMode] = useState(readNotesMode);
  const set = useCallback((next: NotesMode) => {
    setMode(next);
    try {
      localStorage.setItem(NOTES_MODE_STORAGE_KEY, next);
    } catch (err) {
      // Remembering the choice is a convenience; losing it isn't worth interrupting the user.
      console.warn("LarkCode: couldn't remember how to show notes", err);
    }
  }, []);
  return [mode, set];
}
