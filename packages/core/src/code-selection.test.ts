import type { ChatTurn, CodeSelection } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { chatHistory } from "./chat.js";
import { codeSelectionNote, fenced, withCodeSelection } from "./code-selection.js";

const inFile: CodeSelection = {
  file: "src/sum.js",
  range: { startLine: 9, endLine: 10 },
  view: "file",
  text: "  const total = a + b;\n  return total;",
};

describe("code selections in prompts", () => {
  it("quote the selected lines of a file with their numbers before the message", () => {
    expect(withCodeSelection("Why a temporary?", inFile)).toBe(
      "The user selected lines 9–10 of src/sum.js, as the file is now:\n" +
        "```\n 9 |   const total = a + b;\n10 |   return total;\n```\n\n" +
        "Their message is about those lines:\nWhy a temporary?",
    );
  });

  it("quote diff rows as they are, saying what the markers mean", () => {
    const prompt = withCodeSelection("Why?", { ...inFile, view: "diff", text: "-old\n+new" });
    expect(prompt).toContain("in the chunk's diff (lines marked + were added, - removed;");
    expect(prompt).toContain("```\n-old\n+new\n```");
  });

  it("leave a message without a selection as it is", () => {
    expect(withCodeSelection("Hi", undefined)).toBe("Hi");
    expect(codeSelectionNote(undefined)).toBe("");
  });

  it("use a fence longer than any backticks in the code", () => {
    expect(fenced("a ``` b")).toBe("````\na ``` b\n````");
  });

  it("are named in the conversation history", () => {
    const turn: ChatTurn = {
      id: "t1",
      ts: "2026-12-17T10:00:00.000Z",
      trigger: { type: "message", text: "Why?", mode: "explain", code: inFile },
      reasoning: "",
      steps: [],
      reply: ["Because."],
      outcome: "done",
    };
    expect(chatHistory([turn])).toEqual([{ user: "Why? [about lines 9–10 of src/sum.js]", reply: "Because." }]);
  });
});
