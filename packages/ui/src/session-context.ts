import type { HarnessView, SessionView } from "@larkcode/rpc";
import type { CodeSelection } from "@larkcode/schema";
import { createContext, useContext } from "react";
import type { ColorScheme, Highlighter } from "./highlight.js";
import type { SessionActionId } from "./phase-actions.js";
import type { SessionControls, SessionState } from "./use-session.js";

/** What every panel reads: the session, the controls, and how to highlight code. */
export interface SessionContextValue {
  state: SessionState;
  controls: SessionControls;
  /** Runs an actions-bar action, with the reason and discard choice the bar collected. */
  runAction(id: SessionActionId, options?: { reason?: string }): Promise<boolean>;
  highlighter: Highlighter | undefined;
  scheme: ColorScheme;
  /** Lines the user chose to ask about in a code panel, waiting in the chat box for their question. */
  codeQuestion: CodeSelection | undefined;
  /** Puts `selection` in the chat box, replacing any there, for the user to ask about. */
  askAboutCode(selection: CodeSelection): void;
  /** Takes the selected lines out of the chat box. */
  clearCodeQuestion(): void;
}

/** Provided by `App` around the workspace; dockview renders panels inside it. */
export const SessionContext = createContext<SessionContextValue | undefined>(undefined);

/** The session context. @throws Error when used outside `App`. */
export function useSessionContext(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSessionContext must be used inside <SessionContext.Provider>");
  return value;
}

/** The open project's session with `.harness/`. @throws Error when the project isn't set up (the workspace isn't shown then). */
export function useHarness(): { view: SessionView; harness: HarnessView; isBusy: boolean } {
  const { state } = useSessionContext();
  const view = state.view;
  if (!view?.harness) throw new Error("useHarness must be used inside the workspace of a set-up project");
  return { view, harness: view.harness, isBusy: state.busy !== undefined };
}
