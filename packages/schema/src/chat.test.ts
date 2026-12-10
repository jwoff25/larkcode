import { describe, expect, it } from "vitest";
import { ChatSchema, type ChatTurn, ChatTurnSchema, emptyChat, MAX_CHAT_REASONING, MAX_CHAT_TURNS } from "./index.js";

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
