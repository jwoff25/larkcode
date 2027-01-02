import { t } from "@larkcode/i18n";
import { assertNever } from "@larkcode/schema";

/** Something a step finished that now waits for the user. */
export type ReadyStep =
  | { kind: "hld"; title: string }
  | { kind: "lld"; chunkCount: number }
  | { kind: "lld-changes" }
  | { kind: "chunk"; title: string; position: number; total: number }
  | { kind: "quiz"; chunkTitle: string }
  | { kind: "manual-tests"; chunkTitle: string; count: number };

/** A system notification's text. */
export interface Notice {
  title: string;
  body: string;
}

/** What the notifier needs from the window it speaks for. */
export interface ReadyNotifierHost {
  /** Whether any of the app's windows has the focus. */
  isAppFocused: () => boolean;
  /**
   * Shows a system notification. Calls `onClick` when the user clicks it. Returns a function that takes it away, which
   * does nothing once it is gone.
   */
  show: (notice: Notice, onClick: () => void) => () => void;
  /** Brings the window to the front. */
  focusWindow: () => void;
}

/** Tells the user, away from the app, that a step is ready for them. */
export interface ReadyNotifier {
  notify(step: ReadyStep, projectName: string): void;
  /** Takes away the notification on show, if any: the user is back, or the window closed. */
  clear(): void;
}

/** The notification for `step` in the project called `projectName`. */
export function readyNotice(step: ReadyStep, projectName: string): Notice {
  switch (step.kind) {
    case "hld":
      return { title: t`HLD ready in ${projectName}`, body: t`${step.title} is ready to review.` };
    case "lld":
      return {
        title: t`LLD ready in ${projectName}`,
        body: t`The plan of ${step.chunkCount} chunk${step.chunkCount === 1 ? "" : "s"} is ready to review.`,
      };
    case "lld-changes":
      return {
        title: t`LLD changes ready in ${projectName}`,
        body: t`The proposed changes to the rest of the plan are ready to review.`,
      };
    case "chunk":
      return {
        title: t`Chunk ready in ${projectName}`,
        body: t`${step.title} (${step.position} of ${step.total}) is ready to review.`,
      };
    case "quiz":
      return { title: t`Quiz ready in ${projectName}`, body: t`The questions on ${step.chunkTitle} are ready.` };
    case "manual-tests":
      return {
        title: t`Manual tests ready in ${projectName}`,
        body:
          step.count === 0
            ? t`${step.chunkTitle} has nothing to test by hand yet.`
            : t`${step.chunkTitle} has ${step.count} manual test${step.count === 1 ? "" : "s"} to try.`,
      };
    default:
      return assertNever(step);
  }
}

/**
 * One window's notifications. They show only while the user is in another app, and at most one at a time: a newer one
 * replaces the last, which is out of date by then.
 */
export function createReadyNotifier(host: ReadyNotifierHost): ReadyNotifier {
  let dismiss: (() => void) | undefined;
  const clear = (): void => {
    dismiss?.();
    dismiss = undefined;
  };
  return {
    notify: (step, projectName) => {
      if (host.isAppFocused()) return;
      clear();
      dismiss = host.show(readyNotice(step, projectName), host.focusWindow);
    },
    clear,
  };
}
