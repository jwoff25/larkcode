import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { MenuCommand, RpcClient } from "@larkcode/rpc";
import type { CodeSelection } from "@larkcode/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiKeysDialog } from "./api-keys-dialog.js";
import { useColorScheme } from "./color-scheme.js";
import { GitHubDialog } from "./github-dialog.js";
import type { Highlighter } from "./highlight.js";
import { approvedAhead, canRun, chunkDecision, type SessionActionId } from "./phase-actions.js";
import { RecoveryScreen } from "./recovery-screen.js";
import { SessionContext, type SessionContextValue } from "./session-context.js";
import { SettingsDialog } from "./settings-dialog.js";
import { SetupScreen } from "./setup-screen.js";
import { StartScreen } from "./start-screen.js";
import { StatusBar, Toast } from "./status-bar.js";
import { useLanguage } from "./use-language.js";
import { useSession } from "./use-session.js";
import { Workspace } from "./workspace.js";

type Props = {
  client: RpcClient;
  /** Highlights code in the Changes tab; without one, code is shown as plain text. */
  highlighter?: Highlighter;
};

const BUSY_LABELS: Readonly<Record<SessionActionId, Message>> = {
  approve: msg("Approving"),
  reject: msg("Rejecting"),
  back: msg("Going back"),
  next: msg("Preparing the next chunk"),
  plan: msg("Writing the LLD"),
  replan: msg("Updating the LLD"),
  startQuiz: msg("Writing the quiz"),
  skipQuiz: msg("Skipping the quiz"),
  startManualTests: msg("Writing manual tests"),
  skipManualTests: msg("Skipping the manual tests"),
  reexplain: msg("Explaining the chunk again"),
};

/** The LarkCode UI for one window: the project picker, then the session in that project. */
export function App({ client, highlighter }: Props) {
  const scheme = useColorScheme();
  const language = useLanguage();
  // The browser picks the glyphs and line breaks of the language by it: Japanese and Chinese share characters.
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  const [isRejecting, setRejecting] = useState(false);
  const [discardEdits, setDiscardEdits] = useState(false);
  const [isConfirmingChange, setConfirmingChange] = useState(false);
  const [isShowingKeys, setShowingKeys] = useState(false);
  const [isShowingGitHub, setShowingGitHub] = useState(false);
  /** Counts closes of the API keys dialog, so the setup screen reads the keys again. */
  const [keysVersion, setKeysVersion] = useState(0);
  /** The project the Settings dialog was opened for; it closes if another project is opened in the window. */
  const [settingsProject, setSettingsProject] = useState<string | undefined>(undefined);
  /**
   * The terminal panel: the project it was opened in (it is only shown there), whether it is showing, and how many
   * New Terminal commands it has had (each opens a tab).
   */
  const [terminal, setTerminal] = useState<
    { projectRoot: string; isOpen: boolean; newTabRequests: number } | undefined
  >(undefined);
  const [codeQuestion, setCodeQuestion] = useState<CodeSelection | undefined>(undefined);
  const menuCommand = useRef<(command: MenuCommand) => void>(() => {});
  const [state, controls] = useSession(client, (command) => menuCommand.current(command));
  const phase = state.view?.harness?.phase;

  const runAction = async (
    id: SessionActionId,
    options: { reason?: string; confirmed?: boolean } = {},
  ): Promise<boolean> => {
    const label = textOf(BUSY_LABELS[id]);
    switch (id) {
      case "approve":
        if (!options.confirmed && (await changesApprovedChunk())) {
          setConfirmingChange(true);
          return false;
        }
        setConfirmingChange(false);
        return controls.run(label, "session.approve", {});
      case "reject":
        return controls.run(label, "session.reject", { reason: options.reason, discardEdits });
      case "back":
        return controls.run(label, "session.back", { discardEdits });
      case "next":
        return controls.run(label, "session.next", {});
      case "plan":
        return controls.run(label, "session.plan", {});
      case "replan":
        return controls.run(label, "session.replan", {});
      case "startQuiz":
        return controls.run(label, "session.startQuiz", {});
      case "skipQuiz":
        return controls.run(label, "session.skipQuiz", {});
      case "startManualTests":
        return controls.run(label, "session.startManualTests", {});
      case "skipManualTests":
        return controls.run(label, "session.skipManualTests", {});
      case "reexplain":
        return controls.run(label, "session.reexplain", {});
    }
  };

  /**
   * Whether moving on from the chunk on show would undo approvals: it is one the user approved and went back to, they
   * changed the project since, and approved chunks are kept after it. A failed check counts as changed, so the user
   * is asked rather than surprised.
   */
  const changesApprovedChunk = async (): Promise<boolean> => {
    const harness = state.view?.harness;
    if (!harness || chunkDecision(harness) !== "approved" || approvedAhead(harness) === 0) return false;
    return controls.read("session.changedSinceApproval", {}).catch(() => true);
  };

  /** Opens the Settings dialog on the settings as they are on disk now, if a set-up project is open. */
  const openSettings = async (): Promise<void> => {
    const fresh = state.view ? await controls.refreshView() : undefined;
    // Settings live in `config.json`, so they need a set-up project. (A failed refresh shows its own error.)
    if (fresh?.harness) setSettingsProject(fresh.projectRoot);
    else if (fresh || !state.view)
      controls.showNotice(t`Open a project that has LarkCode set up to change its settings.`);
  };

  /** Shows the terminal panel in a set-up project, or hides it. */
  const toggleTerminal = (): void => {
    const projectRoot = state.view?.harness ? state.view.projectRoot : undefined;
    if (projectRoot === undefined) return;
    setTerminal((current) =>
      current?.projectRoot === projectRoot
        ? { ...current, isOpen: !current.isOpen }
        : { projectRoot, isOpen: true, newTabRequests: 0 },
    );
  };

  /** Shows the terminal panel in a set-up project with a new terminal tab. */
  const newTerminal = (): void => {
    const projectRoot = state.view?.harness ? state.view.projectRoot : undefined;
    if (projectRoot === undefined) return;
    setTerminal((current) =>
      current?.projectRoot === projectRoot
        ? { ...current, isOpen: true, newTabRequests: current.newTabRequests + 1 }
        : { projectRoot, isOpen: true, newTabRequests: 1 },
    );
  };

  menuCommand.current = (command) => {
    if (command === "openProject") {
      // With a project open here, the next one opens in another window, so a running step needn't finish first.
      if (state.view || !state.busy) void controls.chooseProject();
      return;
    }
    if (command === "openProjectHere") {
      // Switching this window's project cancels its running step, so wait until it finishes (or is cancelled).
      if (!state.busy) void controls.chooseProject({ inThisWindow: true });
      return;
    }
    if (command === "apiKeys") {
      setShowingKeys(true);
      return;
    }
    if (command === "github") {
      setShowingGitHub(true);
      return;
    }
    if (command === "settings") {
      void openSettings();
      return;
    }
    if (command === "cancel") {
      void controls.cancel();
      return;
    }
    if (command === "toggleTerminal") {
      toggleTerminal();
      return;
    }
    if (command === "newTerminal") {
      newTerminal();
      return;
    }
    const decision = state.view?.harness ? chunkDecision(state.view.harness) : "undecided";
    if (!phase || state.busy || !canRun(phase, command, decision)) return;
    if (command === "reject" && (phase === "AWAIT_DECISION" || phase === "QUIZ" || phase === "VERIFY"))
      setRejecting(true);
    else void runAction(command);
  };

  // Selected lines belong to the project they were chosen in.
  const projectRoot = state.view?.projectRoot;
  const [codeQuestionRoot, setCodeQuestionRoot] = useState(projectRoot);
  if (codeQuestionRoot !== projectRoot) {
    setCodeQuestionRoot(projectRoot);
    setCodeQuestion(undefined);
  }
  const context: SessionContextValue = {
    state,
    controls,
    runAction,
    isConfirmingChange,
    setConfirmingChange,
    runMenuCommand: (command) => menuCommand.current(command),
    highlighter,
    scheme,
    codeQuestion,
    askAboutCode: setCodeQuestion,
    clearCodeQuestion: () => setCodeQuestion(undefined),
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the whole workspace shows text in `language`
  const content = useMemo(() => {
    if (!state.view) return <StartScreen onOpenApiKeys={() => setShowingKeys(true)} />;
    if (state.view.recovery) {
      return <RecoveryScreen projectName={state.view.projectName} recovery={state.view.recovery} />;
    }
    if (!state.view.harness) {
      return (
        <SetupScreen
          projectName={state.view.projectName}
          onOpenApiKeys={() => setShowingKeys(true)}
          keysVersion={keysVersion}
        />
      );
    }
    return (
      <Workspace
        view={state.view}
        harness={state.view.harness}
        scheme={scheme}
        isRejecting={isRejecting}
        setRejecting={setRejecting}
        discardEdits={discardEdits}
        setDiscardEdits={setDiscardEdits}
        onOpenApiKeys={() => setShowingKeys(true)}
        // Through the ref, so the memoised workspace always reaches the latest view and controls.
        onOpenSettings={() => menuCommand.current("settings")}
        terminal={{
          client,
          // Undefined until the terminal is first opened in this project: no shell starts before the user asks.
          isOpen: terminal?.projectRoot === state.view.projectRoot ? terminal.isOpen : undefined,
          onToggle: () => menuCommand.current("toggleTerminal"),
          newTabRequests: terminal?.projectRoot === state.view.projectRoot ? terminal.newTabRequests : 0,
        }}
      />
    );
  }, [state.view, scheme, isRejecting, discardEdits, keysVersion, terminal, client, language]);

  return (
    <SessionContext.Provider value={context}>
      <div className={`app scheme-${scheme}`}>
        {content}
        {state.view?.harness ? <Toast /> : <StatusBar />}
        {isShowingKeys ? (
          <ApiKeysDialog
            onClose={() => {
              setShowingKeys(false);
              setKeysVersion((version) => version + 1);
            }}
          />
        ) : null}
        {isShowingGitHub ? <GitHubDialog onClose={() => setShowingGitHub(false)} /> : null}
        {state.view?.harness && state.view.projectRoot === settingsProject ? (
          <SettingsDialog settings={state.view.harness.settings} onClose={() => setSettingsProject(undefined)} />
        ) : null}
      </div>
    </SessionContext.Provider>
  );
}
