import type { HarnessView, MenuCommand, SessionView } from "@larkcode/rpc";
import type { CodeSelection } from "@larkcode/schema";
import { createContext, useContext } from "react";
import type { ColorScheme, Highlighter } from "./highlight.js";
import type { SessionActionId } from "./phase-actions.js";
import type { SessionControls, SessionState } from "./use-session.js";

/** What every panel reads: the session, the controls, and how to highlight code. */
export interface SessionContextValue {
  state: SessionState;
  controls: SessionControls;
  /**
   * Runs an actions-bar action, with the reason and discard choice the bar collected. Moving on from an approved
   * chunk the user changed asks first (see `isConfirmingChange`), unless `confirmed`.
   */
  runAction(id: SessionActionId, options?: { reason?: string; confirmed?: boolean }): Promise<boolean>;
  /**
   * True while the actions bar asks whether to keep the user's change to an approved chunk, which undoes the approval
   * of the approved chunks kept after it.
   */
  isConfirmingChange: boolean;
  setConfirmingChange(isConfirming: boolean): void;
  /** Carries out a command as if chosen from the host's menu, such as opening Settings. */
  runMenuCommand(command: MenuCommand): void;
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

/** The open project's session and state. @throws Error when the project isn't set up (the workspace isn't shown then). */
export function useHarness(): { view: SessionView; harness: HarnessView; isBusy: boolean } {
  const { state } = useSessionContext();
  const view = state.view;
  if (!view?.harness) throw new Error("useHarness must be used inside the workspace of a set-up project");
  return { view, harness: view.harness, isBusy: state.busy !== undefined };
}
