const OPEN = "<think>";
const CLOSE = "</think>";

/** What one piece of a streamed reply held: thinking, answer, or both. */
export interface SplitText {
  thought: string;
  text: string;
}

/**
 * Tells thinking from answer in a streamed reply that opens with `<think>` tags, as local models and some servers send
 * it instead of in a field of its own. A tag may arrive in pieces, so its start is held back until it is clear.
 */
export class InlineThoughts {
  private state: "start" | "thinking" | "answering" = "start";
  private held = "";

  push(delta: string): SplitText {
    if (this.state === "answering") return { thought: "", text: delta };
    this.held += delta;
    if (this.state === "start") {
      const start = this.held.trimStart();
      if (start.length < OPEN.length && OPEN.startsWith(start)) return { thought: "", text: "" };
      if (!start.startsWith(OPEN)) return { thought: "", text: this.answer(this.held) };
      this.state = "thinking";
      this.held = start.slice(OPEN.length);
    }
    const end = this.held.indexOf(CLOSE);
    if (end !== -1) {
      const thought = this.held.slice(0, end);
      return { thought, text: this.answer(this.held.slice(end + CLOSE.length)) };
    }
    // The end of what arrived may be the start of the closing tag.
    const settled = Math.max(0, this.held.length - CLOSE.length + 1);
    const thought = this.held.slice(0, settled);
    this.held = this.held.slice(settled);
    return { thought, text: "" };
  }

  private answer(text: string): string {
    this.state = "answering";
    this.held = "";
    return text;
  }
}
