import type { Activity } from "@larkcode/core";
import { MAX_CHAT_REASONING } from "@larkcode/schema";
import type { ProgressEvent } from "./progress-messages.js";

/** Something work says while it runs: a step, an activity, a new model call, or a piece of that model's reasoning. */
export type OutputEvent =
  | { type: "progress"; event: ProgressEvent }
  | { type: "activity"; activity: Activity }
  | { type: "model-call" }
  | { type: "reasoning"; delta: string };

/**
 * What work in the background says, kept until the user waits for that work: `follow` then hands over what was said so
 * far, and everything after it as it happens. Nothing reaches the chat before that, so it never mixes with what the
 * user is doing meanwhile.
 */
export class BackgroundOutput {
  private said: OutputEvent[] = [];
  private listener: ((event: OutputEvent) => void) | undefined;

  /** Passes `event` to whoever follows this work, or keeps it for them. */
  emit(event: OutputEvent): void {
    if (this.listener) this.listener(event);
    else this.said = withEvent(this.said, event);
  }

  /** Sends `listener` what was said so far, then the rest as it comes. Returns a function that stops it. */
  follow(listener: (event: OutputEvent) => void): () => void {
    const said = this.said;
    this.said = [];
    this.listener = listener;
    for (const event of said) listener(event);
    return () => {
      this.listener = undefined;
    };
  }
}

/**
 * `events` with `event` added. An activity takes the place of its key's last report, and reasoning joins the piece
 * before it (up to what a chat turn keeps), so hours of streaming stay small.
 */
function withEvent(events: readonly OutputEvent[], event: OutputEvent): OutputEvent[] {
  const last = events.at(-1);
  if (event.type === "reasoning" && last?.type === "reasoning") {
    const delta = (last.delta + event.delta).slice(-MAX_CHAT_REASONING);
    return [...events.slice(0, -1), { type: "reasoning", delta }];
  }
  if (event.type === "activity") {
    const { key } = event.activity;
    const index = events.findIndex((earlier) => earlier.type === "activity" && earlier.activity.key === key);
    if (index !== -1) return events.with(index, event);
  }
  return [...events, event];
}
