import type { Phase } from "@larkcode/schema";
import { useCallback, useEffect, useState } from "react";

/** Where the browser remembers that the user closed the Done card of the project at `projectRoot`. */
export function doneDismissedStorageKey(projectRoot: string): string {
  return `larkcode.doneDismissed:${projectRoot}`;
}

function loadDismissed(projectRoot: string): boolean {
  try {
    return localStorage.getItem(doneDismissedStorageKey(projectRoot)) === "true";
  } catch {
    // Storage can be unavailable; the card is then shown.
    return false;
  }
}

function saveDismissed(projectRoot: string, isDismissed: boolean): void {
  try {
    if (isDismissed) localStorage.setItem(doneDismissedStorageKey(projectRoot), "true");
    else localStorage.removeItem(doneDismissedStorageKey(projectRoot));
  } catch (err) {
    // The choice still holds until the window closes; not remembering it isn't worth interrupting the user.
    console.warn("LarkCode: couldn't remember that the Done card was closed", err);
  }
}

/**
 * Whether the user closed the Done card, and how to close it. It stays closed, also after the app restarts, until the
 * project leaves DONE: the next task that finishes shows the card again.
 */
export function useDoneDismissed(projectRoot: string, phase: Phase): { isDismissed: boolean; dismiss: () => void } {
  const [isDismissed, setDismissed] = useState(() => loadDismissed(projectRoot));

  useEffect(() => {
    if (phase === "DONE") return;
    setDismissed(false);
    saveDismissed(projectRoot, false);
  }, [projectRoot, phase]);

  const dismiss = useCallback(() => {
    setDismissed(true);
    saveDismissed(projectRoot, true);
  }, [projectRoot]);

  return { isDismissed: phase === "DONE" && isDismissed, dismiss };
}
