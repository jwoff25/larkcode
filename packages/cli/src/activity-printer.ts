import type { Activity, ActivityListener } from "@larkcode/core";
import type { Io } from "./io.js";

/** How often, at most, a sub-step that is still running prints an update (such as how much a model has written). */
export const ACTIVITY_UPDATE_INTERVAL_MS = 15_000;

/**
 * Prints what a long command is doing: notes (what it found or decided) as plain lines, and, indented under them,
 * each sub-step when it starts and when it ends (with how long it took), and, for one that runs long, an update at most every
 * `ACTIVITY_UPDATE_INTERVAL_MS`, so a terminal or a log shows it is still alive without a line a second.
 */
export function activityPrinter(io: Pick<Io, "out">, now: () => number = Date.now): ActivityListener {
  /** When each running sub-step last printed. */
  const printedAt = new Map<string, number>();
  return ({ key, message, done, isNote }: Activity) => {
    if (isNote) {
      io.out(message);
      return;
    }
    const last = printedAt.get(key);
    const at = now();
    if (done) printedAt.delete(key);
    else if (last !== undefined && at - last < ACTIVITY_UPDATE_INTERVAL_MS) return;
    else printedAt.set(key, at);
    io.out(`  · ${message}`);
  };
}

/** Prints only the notes about what is left for the user to look at, for output nobody watches, such as a log. */
export function openNotePrinter(io: Pick<Io, "err">): ActivityListener {
  return ({ message, isOpen }) => {
    if (isOpen) io.err(message);
  };
}
