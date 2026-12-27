import { scriptedProvider } from "@larkcode/providers/testing";
import type { ChatTurn } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { recordChatTurn } from "./chat.js";
import { compactConversation, loadConversation, renderConversation, splitAtSummary } from "./chat-history.js";
import { initHarness } from "./init.js";
import { HarnessStore } from "./store.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
/** A window whose share for the conversation is 2,400 tokens, so its recent turns keep about 1,200. */
const SMALL = { maxContext: 32_000 };
/** A reply of about 300 tokens. */
const LONG_REPLY = "word ".repeat(216);

const turn = (text: string, overrides: Partial<ChatTurn> = {}): Omit<ChatTurn, "id"> => ({
  ts: "2026-12-27T10:00:00.000Z",
  trigger: { type: "message", text, mode: "code" },
  reasoning: "",
  steps: [],
  reply: [LONG_REPLY],
  outcome: "done",
  ...overrides,
});

async function chatOf(count: number) {
  const root = await tempDir();
  await makeRepoWithCommit(root);
  await initHarness(root);
  for (let i = 1; i <= count; i++) await recordChatTurn(root, turn(`message ${i}`));
  return { root, store: new HarnessStore(root) };
}

const summaryReply = (summary: string) => JSON.stringify({ summary });

describe("loadConversation", () => {
  it("sends every turn in full while the conversation fits", async () => {
    const { store } = await chatOf(20);
    const { provider, requests } = scriptedProvider([]);

    const conversation = await loadConversation({ store, chat: await store.readChat(), provider, role: "planner" });

    expect(conversation.summary).toBeUndefined();
    expect(conversation.recent).toHaveLength(20);
    expect(requests).toEqual([]);
  });

  it("summarizes the older turns once it is too long, saves the summary and keeps the turns", async () => {
    const { store } = await chatOf(10);
    const { provider, requests } = scriptedProvider([summaryReply("They want dark mode.")], SMALL);

    const conversation = await loadConversation({ store, chat: await store.readChat(), provider, role: "planner" });

    expect(conversation.summary).toBe("They want dark mode.");
    expect(conversation.recent.map((entry) => entry.user)).toEqual(["message 8", "message 9", "message 10"]);
    expect(requests[0]?.messages[0]?.content).toContain("User: message 1\n");
    expect(requests[0]?.messages[0]?.content).not.toContain("message 8");
    const chat = await store.readChat();
    expect(chat.summary).toEqual({ through: "t7", text: "They want dark mode." });
    expect(chat.turns).toHaveLength(10);
  });

  it("reuses the saved summary, and folds it into the next one when the chat outgrows it", async () => {
    const { root, store } = await chatOf(10);
    const { provider, requests } = scriptedProvider([summaryReply("First."), summaryReply("Second.")], SMALL);
    const load = async () => loadConversation({ store, chat: await store.readChat(), provider, role: "planner" });
    await load();

    await recordChatTurn(root, turn("message 11"));
    expect(await load()).toMatchObject({ summary: "First." });
    expect(requests).toHaveLength(1);

    for (let i = 12; i <= 18; i++) await recordChatTurn(root, turn(`message ${i}`));
    expect(await load()).toMatchObject({ summary: "Second." });
    const prompt = requests[1]?.messages[0]?.content ?? "";
    expect(prompt).toContain("A summary of the older part of the conversation:\nFirst.");
    expect(prompt).not.toContain("message 7\n");
    expect((await store.readChat()).summary?.through).toBe("t15");
  });

  it("goes on without the oldest turns when the summary fails, and saves nothing", async () => {
    const { store } = await chatOf(10);
    const { provider } = scriptedProvider(["no", "no", "no"], SMALL);

    const conversation = await loadConversation({ store, chat: await store.readChat(), provider, role: "planner" });

    expect(conversation.summary).toBeUndefined();
    expect(conversation.recent).toHaveLength(3);
    expect((await store.readChat()).summary).toBeUndefined();
  });

  it("stops when the step is cancelled", async () => {
    const { store } = await chatOf(10);
    const { provider } = scriptedProvider(["no", "no", "no"], SMALL);
    const signal = AbortSignal.abort();

    await expect(
      loadConversation({ store, chat: await store.readChat(), provider, role: "planner", signal }),
    ).rejects.toThrow();
  });

  it("cuts one huge message instead of letting it push the others out", async () => {
    const { root, store } = await chatOf(1);
    await recordChatTurn(root, turn("x".repeat(100_000), { reply: ["Read it."] }));
    const { provider, requests } = scriptedProvider([], SMALL);

    const { recent } = await loadConversation({ store, chat: await store.readChat(), provider, role: "planner" });

    expect(requests).toEqual([]);
    expect(recent[0]?.user).toBe("message 1");
    expect(recent[1]?.user).toMatch(/x\n\[\.\.\. cut to fit/);
  });
});

describe("a summary of an earlier task", () => {
  it("is dropped when the task starts over", async () => {
    const { root, store } = await chatOf(2);
    await store.writeChat({ ...(await store.readChat()), summary: { through: "t1", text: "Old task." } });
    expect(splitAtSummary(await store.readChat())).toMatchObject({ summary: { text: "Old task." } });

    await recordChatTurn(root, turn("new", { startsOver: true }));

    const chat = await store.readChat();
    expect(chat.summary).toBeUndefined();
    // A summary left behind by anything else is ignored too.
    const stale = splitAtSummary({ ...chat, summary: { through: "t1", text: "Old task." } });
    expect(stale.summary).toBeUndefined();
    expect(stale.recent).toHaveLength(1);
  });
});

describe("renderConversation", () => {
  it("is nothing for an empty chat, and gives the summary before the turns", () => {
    expect(renderConversation({ summary: undefined, recent: [] })).toBeUndefined();
    expect(renderConversation({ summary: "S", recent: [{ user: "hi", reply: "yo" }] })).toBe(
      "A summary of the older part of the conversation:\nS\n\nThe conversation so far, oldest first:\nUser: hi\nLarkCode: yo",
    );
  });
});

describe("compactConversation", () => {
  it("summarizes every turn now, though the conversation still fits, and keeps the turns", async () => {
    const { store } = await chatOf(4);
    const { provider, requests } = scriptedProvider([summaryReply("They want dark mode.")]);
    const chat = await store.readChat();

    const result = await compactConversation({ store, chat, provider, role: "planner", focus: "the colours" });

    expect(result).toMatchObject({ turns: 4 });
    expect(result?.tokensAfter).toBeLessThan(result?.tokensBefore ?? 0);
    expect(requests[0]?.messages[0]?.content).toContain("keep this above all: the colours");
    expect(requests[0]?.messages[0]?.content).toContain("User: message 4\n");
    const saved = await store.readChat();
    expect(saved.turns).toHaveLength(4);
    expect(saved.summary).toEqual({ through: "t4", text: "They want dark mode." });
  });

  it("leaves the turn that compacted out of the conversation, so compacting again does nothing", async () => {
    const { root, store } = await chatOf(4);
    const { provider, requests } = scriptedProvider([summaryReply("Dark mode.")]);
    await compactConversation({ store, chat: await store.readChat(), provider, role: "planner" });
    await recordChatTurn(
      root,
      turn("", { trigger: { type: "action", label: "Compact the conversation" }, route: "context" }),
    );
    const chat = await store.readChat();

    expect(await loadConversation({ store, chat, provider, role: "planner" })).toEqual({
      summary: "Dark mode.",
      recent: [],
    });
    expect(await compactConversation({ store, chat, provider, role: "planner" })).toBeUndefined();
    expect(requests).toHaveLength(1);
  });

  it("doesn't call the model for a conversation too short to gain from it", async () => {
    const { root, store } = await chatOf(0);
    await recordChatTurn(root, turn("Hi", { reply: ["Hello."] }));
    const { provider, requests } = scriptedProvider([]);

    const chat = await store.readChat();
    expect(await compactConversation({ store, chat, provider, role: "planner" })).toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("changes nothing when the summary fails", async () => {
    const { store } = await chatOf(4);
    const { provider } = scriptedProvider(["no", "no", "no"]);

    const chat = await store.readChat();
    await expect(compactConversation({ store, chat, provider, role: "planner" })).rejects.toThrow();
    expect((await store.readChat()).summary).toBeUndefined();
  });
});
