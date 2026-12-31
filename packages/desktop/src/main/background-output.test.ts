import { MAX_CHAT_REASONING } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { BackgroundOutput, type OutputEvent } from "./background-output.js";

const reasoning = (delta: string): OutputEvent => ({ type: "reasoning", delta });
const step = (key: string, message: string): OutputEvent => ({ type: "activity", activity: { key, message } });

describe("BackgroundOutput", () => {
  it("hands over what was said so far, then the rest as it comes, until it is unfollowed", () => {
    const output = new BackgroundOutput();
    const heard: OutputEvent[] = [];
    output.emit(reasoning("First. "));

    const unfollow = output.follow((event) => heard.push(event));
    output.emit(reasoning("Second."));
    unfollow();
    output.emit(reasoning("Too late."));

    expect(heard).toEqual([reasoning("First. "), reasoning("Second.")]);
  });

  it("keeps an activity's last report in its place, and each model call's reasoning in one piece", () => {
    const output = new BackgroundOutput();
    const heard: OutputEvent[] = [];
    for (const event of [
      step("build", "Building..."),
      { type: "model-call" } as const,
      reasoning("One "),
      reasoning("two."),
      step("build", "Built"),
      { type: "model-call" } as const,
      reasoning("Three."),
    ]) {
      output.emit(event);
    }

    output.follow((event) => heard.push(event));

    expect(heard).toEqual([
      step("build", "Built"),
      { type: "model-call" },
      reasoning("One two."),
      { type: "model-call" },
      reasoning("Three."),
    ]);
  });

  it("keeps no more of a long piece of reasoning than a chat turn does", () => {
    const output = new BackgroundOutput();
    const heard: OutputEvent[] = [];
    output.emit(reasoning("start"));
    output.emit(reasoning("x".repeat(MAX_CHAT_REASONING)));

    output.follow((event) => heard.push(event));

    expect(heard).toEqual([reasoning("x".repeat(MAX_CHAT_REASONING))]);
  });
});
