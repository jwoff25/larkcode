import { describe, expect, it } from "vitest";
import {
  ChatSchema,
  type ChatTurn,
  ChatTurnSchema,
  CodeSelectionSchema,
  describeCodeSelection,
  emptyChat,
  MAX_CHAT_REASONING,
  MAX_CHAT_TURNS,
  MAX_CODE_SELECTION_CHARS,
} from "./index.js";

const turn = (id: string, overrides: Partial<ChatTurn> = {}): ChatTurn => ({
  id,
  ts: "2026-12-09T10:00:00.000Z",
  trigger: { type: "message", text: "Add a --verbose flag", mode: "code" },
  route: "quick",
  reasoning: "One flag in one file: a quick change.",
  steps: [{ kind: "step", text: "Writing the answer key (hidden)..." }],
  reply: ["Done in one chunk. Review it in the Changes panel."],
  outcome: "done",
  ...overrides,
});

describe("chat.json", () => {
  it("accepts a chat with a message turn, an action turn and an open offer", () => {
    const chat = {
      turns: [
        turn("t1", { route: "offer", offer: { request: "Build a blog", status: "open" } }),
        turn("t2", { trigger: { type: "action", label: "Approve" }, route: undefined, reasoning: "" }),
      ],
    };
    expect(ChatSchema.parse(chat)).toEqual({ mode: "code", ...chat });
  });

  it("starts empty, in code mode", () => {
    expect(ChatSchema.parse(emptyChat())).toEqual({ mode: "code", turns: [] });
  });

  it("keeps explain mode and explain turns", () => {
    const chat = {
      mode: "explain",
      turns: [
        turn("t1", { trigger: { type: "message", text: "What does main do?", mode: "explain" }, route: "explain" }),
      ],
    };
    expect(ChatSchema.parse(chat)).toEqual(chat);
    expect(ChatSchema.safeParse({ mode: "agent", turns: [] }).success).toBe(false);
  });

  it("refuses an empty message, a bad id, an unknown mode and too much reasoning", () => {
    expect(ChatTurnSchema.safeParse(turn("t1", { trigger: { type: "message", text: "", mode: "code" } })).success).toBe(
      false,
    );
    expect(ChatTurnSchema.safeParse(turn("turn-1")).success).toBe(false);
    expect(
      ChatTurnSchema.safeParse({ ...turn("t1"), trigger: { type: "message", text: "hi", mode: "agent" } }).success,
    ).toBe(false);
    expect(ChatTurnSchema.safeParse(turn("t1", { reasoning: "x".repeat(MAX_CHAT_REASONING + 1) })).success).toBe(false);
  });

  it("caps the number of turns", () => {
    const turns = Array.from({ length: MAX_CHAT_TURNS + 1 }, (_, i) => turn(`t${i + 1}`));
    expect(ChatSchema.safeParse({ turns }).success).toBe(false);
  });
});

describe("code selections", () => {
  const selection = { file: "src/a.ts", range: { startLine: 3, endLine: 5 }, view: "file" as const, text: "a\nb\nc" };

  it("ride on a message turn", () => {
    const parsed = ChatTurnSchema.parse(
      turn("t1", { trigger: { type: "message", text: "Why?", mode: "explain", code: selection } }),
    );
    expect(parsed.trigger).toMatchObject({ code: selection });
  });

  it("refuse paths outside the project, backwards ranges and oversized code", () => {
    expect(CodeSelectionSchema.safeParse({ ...selection, file: "../x.ts" }).success).toBe(false);
    expect(CodeSelectionSchema.safeParse({ ...selection, range: { startLine: 5, endLine: 3 } }).success).toBe(false);
    expect(
      CodeSelectionSchema.safeParse({ ...selection, text: "x".repeat(MAX_CODE_SELECTION_CHARS + 1) }).success,
    ).toBe(false);
  });

  it("are described as a line or a range", () => {
    expect(describeCodeSelection(selection)).toBe("lines 3–5 of src/a.ts");
    expect(describeCodeSelection({ ...selection, range: { startLine: 7, endLine: 7 } })).toBe("line 7 of src/a.ts");
  });
});

describe("terminal selections", () => {
  const output = { view: "terminal" as const, terminal: 2, shell: "zsh", text: "Error: no such file" };

  it("ride on a message turn as the selection", () => {
    const parsed = ChatTurnSchema.parse(
      turn("t1", { trigger: { type: "message", text: "Why?", mode: "code", code: output } }),
    );
    expect(parsed.trigger).toMatchObject({ code: output });
  });

  it("refuse empty or oversized output and a tab number below 1", () => {
    expect(CodeSelectionSchema.safeParse({ ...output, text: "" }).success).toBe(false);
    expect(CodeSelectionSchema.safeParse({ ...output, terminal: 0 }).success).toBe(false);
    expect(CodeSelectionSchema.safeParse({ ...output, text: "x".repeat(MAX_CODE_SELECTION_CHARS + 1) }).success).toBe(
      false,
    );
    expect(CodeSelectionSchema.safeParse({ ...output, file: "src/a.ts" }).success).toBe(false);
  });

  it("are described by their terminal", () => {
    expect(describeCodeSelection(output)).toBe("output from terminal 2");
  });
});
