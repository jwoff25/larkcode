import type { ActionResult, MethodHandlers, SessionView } from "@larkcode/rpc";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { composerPlaceholder } from "./chat/chat-panel.js";
import { parseBlocks } from "./chat/markdown.js";
import { formatElapsed } from "./chat/turn-view.js";
import { chatTurn, fakeSession, harnessView, result, sessionView, userError } from "./test-fixtures.js";
import { CHAT_MAX_WIDTH, CHAT_MIN_WIDTH, clampChatWidth } from "./workspace.js";

afterEach(() => localStorage.clear());

const idle = (overrides: Parameters<typeof harnessView>[0] = {}) =>
  sessionView(harnessView({ phase: "SPEC", presented: null, chunkId: null, request: null, quiz: null, ...overrides }));

async function openApp(view: SessionView, overrides: Partial<MethodHandlers> = {}) {
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => view), ...overrides });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await screen.findByRole("region", { name: "Chat" });
  return session;
}

const messageBox = () => screen.getByRole("textbox", { name: "Message LarkCode" });

describe("the chat", () => {
  it("shows a turn's reply, with its reasoning and steps collapsed until opened", async () => {
    await openApp(idle({ chat: [chatTurn()] }));

    const turn = screen.getByRole("article", { name: "Your message" });
    expect(within(turn).getByText("Add a sum function")).toBeTruthy();
    expect(within(turn).getByText("Quick change")).toBeTruthy();
    expect(within(turn).getByText("sum").tagName).toBe("CODE");
    expect(within(turn).getByText("Sum numbers").tagName).toBe("STRONG");
    expect(within(turn).queryByText("One small function in src/sum.js.")).toBeNull();
    expect(within(turn).queryByText("Planning the chunks...")).toBeNull();

    fireEvent.click(within(turn).getByRole("button", { name: /Thought process/ }));
    expect(within(turn).getByText("One small function in src/sum.js.")).toBeTruthy();
    const steps = within(turn).getByRole("button", { name: /2 steps/ });
    expect(steps.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(steps);
    expect(steps.getAttribute("aria-expanded")).toBe("true");
    expect(within(turn).getByText("Planning the chunks...")).toBeTruthy();
  });

  it("shows a button press as a small line and a failed step as an error", async () => {
    const failed = chatTurn({
      id: "t2",
      trigger: { type: "action", label: "Approve" },
      route: undefined,
      reasoning: "",
      steps: [],
      reply: ["Can't approve anything now."],
      outcome: "failed",
    });
    await openApp(idle({ chat: [failed] }));

    const turn = screen.getByRole("article", { name: "Approve" });
    expect(within(turn).getByText("Can't approve anything now.").closest(".chat-error")).toBeTruthy();
  });

  it("sends a message in the project's mode, switches the mode on the session, and cycles it with Shift+Tab", async () => {
    const planView = idle({ chatMode: "plan" });
    const { handlers } = await openApp(idle(), {
      "session.setChatMode": vi.fn(async () => result(planView)),
      "session.chat": vi.fn(async () => result(planView)),
    });
    expect(messageBox().getAttribute("placeholder")).toBe("Ask a question or describe a change…");

    fireEvent.click(screen.getByRole("button", { name: /Switch mode|Code/, expanded: false }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Plan/ }));
    await waitFor(() => expect(handlers["session.setChatMode"]).toHaveBeenCalledWith({ mode: "plan" }));
    await waitFor(() => expect(messageBox().getAttribute("placeholder")).toMatch(/drafts a High Level Design first/));

    fireEvent.change(messageBox(), { target: { value: "build a blog" } });
    fireEvent.keyDown(messageBox(), { key: "Enter" });
    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({ message: "build a blog", mode: "plan" }),
    );

    await waitFor(() => expect(screen.getByRole("button", { name: /Plan/, expanded: false })).toBeTruthy());
    fireEvent.keyDown(messageBox(), { key: "Tab", shiftKey: true });
    await waitFor(() => expect(handlers["session.setChatMode"]).toHaveBeenLastCalledWith({ mode: "explain" }));
  });

  it("shows explain mode as read-only: its own placeholder, a badge, and the decision card's actions disabled", async () => {
    await openApp(sessionView(harnessView({ chatMode: "explain" })));

    expect(messageBox().getAttribute("placeholder")).toBe("Ask about the HLD, the LLD or the code…");
    expect(screen.getByText("Read-only")).toBeTruthy();
    expect(screen.getByText(/Explain mode is read-only/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps Shift+Enter for a new line and doesn't send an empty message", async () => {
    const { handlers } = await openApp(idle());
    fireEvent.keyDown(messageBox(), { key: "Enter" });
    fireEvent.change(messageBox(), { target: { value: "line one" } });
    fireEvent.keyDown(messageBox(), { key: "Enter", shiftKey: true });
    expect(handlers["session.chat"]).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("fills the chat box from an example on the empty chat", async () => {
    await openApp(idle());
    expect(screen.getByText("What should we build in demo?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a --verbose flag to the CLI" }));
    expect((messageBox() as HTMLTextAreaElement).value).toBe("Add a --verbose flag to the CLI");
  });

  it("offers a full plan for a big request, and takes the offer", async () => {
    const offer = chatTurn({
      route: "offer",
      offer: { request: "Build a blog", status: "open" },
      reply: ["This is bigger than a quick change. Want me to draft a full plan?"],
    });
    const { handlers } = await openApp(idle({ chat: [offer] }));

    fireEvent.click(screen.getByRole("button", { name: "Draft a full plan" }));

    await waitFor(() => expect(handlers["session.takeOffer"]).toHaveBeenCalledWith({ turnId: "t1", choice: "plan" }));
  });

  it("says how a settled offer went, without the buttons", async () => {
    const offer = chatTurn({ route: "offer", offer: { request: "Build a blog", status: "quick" } });
    await openApp(idle({ chat: [offer] }));
    expect(screen.getByText("You chose a quick change.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Draft a full plan" })).toBeNull();
  });

  it("streams the turn in progress: the message, reasoning (collapsed) and steps, with a Stop button", async () => {
    let finish: (value: ActionResult) => void = () => {};
    const chat = vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve)));
    const { server, handlers } = await openApp(idle(), { "session.chat": chat });

    fireEvent.change(messageBox(), { target: { value: "add a flag" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    server.notify("session.reasoning", { delta: "The user wants " });
    server.notify("session.reasoning", { delta: "a flag." });
    server.notify("session.progress", { message: "Planning the chunks..." });

    const live = await screen.findByRole("article", { name: "Your message" });
    expect(within(live).getByText("add a flag")).toBeTruthy();
    const thinking = await within(live).findByRole("button", { name: /Thinking…/ });
    expect(within(live).queryByText("The user wants a flag.")).toBeNull();
    fireEvent.click(thinking);
    expect(within(live).getByText("The user wants a flag.")).toBeTruthy();
    expect(within(live).getByText("Planning the chunks...")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(handlers["session.cancel"]).toHaveBeenCalled());
    finish(result(idle({ chat: [chatTurn({ trigger: { type: "message", text: "add a flag", mode: "code" } })] })));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  });

  it("queues messages sent while busy and sends them in order once LarkCode is free", async () => {
    const finishes: Array<(value: ActionResult) => void> = [];
    const chat = vi.fn(() => new Promise<ActionResult>((resolve) => finishes.push(resolve)));
    const { handlers } = await openApp(idle(), { "session.chat": chat });

    fireEvent.change(messageBox(), { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Stop" });
    expect(messageBox().getAttribute("placeholder")).toBe("Queue a message for when LarkCode is free…");

    fireEvent.change(messageBox(), { target: { value: "second" } });
    fireEvent.keyDown(messageBox(), { key: "Enter" });
    fireEvent.change(messageBox(), { target: { value: "third" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue message" }));

    const queue = screen.getByRole("region", { name: "Queued messages" });
    expect(
      within(queue)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["second", "third"]);
    expect(within(queue).getByText(/2 queued/)).toBeTruthy();
    expect(messageBox()).toHaveProperty("value", "");
    expect(handlers["session.chat"]).toHaveBeenCalledTimes(1);

    finishes[0]?.(result(idle()));
    await waitFor(() => expect(handlers["session.chat"]).toHaveBeenCalledTimes(2));
    expect(handlers["session.chat"]).toHaveBeenLastCalledWith({ message: "second", mode: "code" });
    expect(within(screen.getByRole("region", { name: "Queued messages" })).getAllByRole("listitem")).toHaveLength(1);

    finishes[1]?.(result(idle()));
    await waitFor(() => expect(handlers["session.chat"]).toHaveBeenCalledTimes(3));
    expect(handlers["session.chat"]).toHaveBeenLastCalledWith({ message: "third", mode: "code" });
    expect(screen.queryByRole("region", { name: "Queued messages" })).toBeNull();
    finishes[2]?.(result(idle()));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  });

  it("lets a queued message be edited (also with Up) or removed before it is sent", async () => {
    let finish: (value: ActionResult) => void = () => {};
    const chat = vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve)));
    const { handlers } = await openApp(idle(), { "session.chat": chat });

    fireEvent.change(messageBox(), { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Stop" });
    for (const text of ["keep me", "drop me", "fix me"]) {
      fireEvent.change(messageBox(), { target: { value: text } });
      fireEvent.keyDown(messageBox(), { key: "Enter" });
    }

    fireEvent.keyDown(messageBox(), { key: "ArrowUp" });
    expect(messageBox()).toHaveProperty("value", "fix me");
    const queue = screen.getByRole("region", { name: "Queued messages" });
    fireEvent.click(within(queue).getAllByRole("button", { name: "Remove queued message" })[1] as HTMLElement);
    fireEvent.click(within(queue).getByRole("button", { name: "Edit queued message" }));
    expect(messageBox()).toHaveProperty("value", "keep me\n\nfix me");
    expect(screen.queryByRole("region", { name: "Queued messages" })).toBeNull();

    fireEvent.change(messageBox(), { target: { value: "fixed" } });
    fireEvent.keyDown(messageBox(), { key: "Enter" });
    finish(result(idle()));
    await waitFor(() => expect(handlers["session.chat"]).toHaveBeenCalledTimes(2));
    expect(handlers["session.chat"]).toHaveBeenLastCalledWith({ message: "fixed", mode: "code" });
  });

  it("pauses the queue after a failure or Stop until the user resumes it", async () => {
    // The first message fails, but only once a message is queued behind it; later ones wait to be finished.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const finishes: Array<(value: ActionResult) => void> = [];
    const chat = vi.fn(() => new Promise<ActionResult>((resolve) => finishes.push(resolve)));
    chat.mockImplementationOnce(async () => {
      await gate;
      return userError("The planner model failed.");
    });
    const { handlers } = await openApp(idle(), { "session.chat": chat });

    fireEvent.change(messageBox(), { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Stop" });
    fireEvent.change(messageBox(), { target: { value: "after" } });
    fireEvent.keyDown(messageBox(), { key: "Enter" });
    release();

    const queue = await screen.findByText(/Queue paused/);
    expect(queue).toBeTruthy();
    expect(handlers["session.chat"]).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(handlers["session.chat"]).toHaveBeenCalledTimes(2));
    expect(handlers["session.chat"]).toHaveBeenLastCalledWith({ message: "after", mode: "code" });

    // Stop with a message waiting pauses it too.
    fireEvent.change(messageBox(), { target: { value: "later" } });
    fireEvent.keyDown(messageBox(), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(handlers["session.cancel"]).toHaveBeenCalled());
    finishes[0]?.(result(idle()));
    await screen.findByText(/Queue paused/);
    expect(handlers["session.chat"]).toHaveBeenCalledTimes(2);
  });

  it("shows an error once: in the chat when the turn recorded it, else in a banner", async () => {
    const failedTurn = chatTurn({ reply: ["The planner model failed."], outcome: "failed" });
    await openApp(idle(), {
      "session.chat": vi.fn(async () => userError("The planner model failed.")),
      "session.getView": vi.fn(async () => idle({ chat: [failedTurn] })),
    });

    fireEvent.change(messageBox(), { target: { value: "hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(
        within(screen.getByRole("article", { name: "Your message" })).getByText("The planner model failed."),
      ).toBeTruthy(),
    );
    expect(screen.getAllByText("The planner model failed.")).toHaveLength(1);
    expect(document.querySelector(".chat-banner")).toBeNull();
  });

  it("shows the next step above the chat box, and nothing to do while it waits for a message", async () => {
    await openApp(sessionView());
    const card = screen.getByRole("region", { name: "Next step" });
    expect(within(card).getByText("1 of 2")).toBeTruthy();
    expect(within(card).getByText("Chunk 001 title")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(messageBox().getAttribute("placeholder")).toBe("Ask about this chunk or the LLD…");
  });
});

describe("chat helpers", () => {
  it("says what the chat box does in each phase", () => {
    expect(composerPlaceholder("SPEC", "code", false)).toBe("Ask a question or describe a change…");
    expect(composerPlaceholder("DONE", "plan", false)).toMatch(/drafts a High Level Design first/);
    expect(composerPlaceholder("SPEC_REVIEW", "code", false)).toBe("Ask for changes to the HLD…");
    expect(composerPlaceholder("PLAN_REVIEW", "code", false)).toBe("Ask for changes to the LLD…");
    expect(composerPlaceholder("REPLAN_REVIEW", "code", false)).toBe("Ask for changes to the updated LLD…");
    expect(composerPlaceholder("AWAIT_DECISION", "code", false)).toBe("Ask about this chunk or the LLD…");
    expect(composerPlaceholder("SPEC", "code", true)).toBe("Answer the planner's question…");
  });

  it("parses paragraphs, lists and code fences", () => {
    expect(parseBlocks("One\ntwo\n\n- a\n- b\n1. c\n```\nx = 1\n```\nend")).toEqual([
      { kind: "paragraph", text: "One\ntwo" },
      {
        kind: "list",
        ordered: false,
        start: 1,
        items: [
          { text: "a", children: [] },
          { text: "b", children: [] },
        ],
      },
      { kind: "list", ordered: true, start: 1, items: [{ text: "c", children: [] }] },
      { kind: "code", text: "x = 1" },
      { kind: "paragraph", text: "end" },
    ]);
  });

  it("formats the elapsed time and keeps the chat width in bounds", () => {
    expect(formatElapsed(7)).toBe("7s");
    expect(formatElapsed(65)).toBe("1m 05s");
    expect(clampChatWidth(10)).toBe(CHAT_MIN_WIDTH);
    expect(clampChatWidth(5000)).toBe(CHAT_MAX_WIDTH);
    expect(clampChatWidth(500.4)).toBe(500);
  });
});

describe("resuming an interrupted step", () => {
  const saved = { savedSteps: 3, updatedAt: "2026-12-12T10:00:00.000Z" };

  it("resumes an interrupted plan with the phase's own step, or starts over", async () => {
    const view = idle({
      phase: "PLAN",
      resume: { trigger: { type: "action", label: "Write the LLD" }, ...saved },
    });
    const { handlers } = await openApp(view);
    const card = screen.getByRole("region", { name: "Next step" });
    expect(within(card).getByText(/with 3 finished steps saved/)).toBeTruthy();

    expect(within(card).getByRole("button", { name: "Start over" })).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Resume: Write the LLD" }));
    await waitFor(() => expect(handlers["session.plan"]).toHaveBeenCalledWith({}));
  });

  it("throws the saved work away on Start over", async () => {
    const { handlers } = await openApp(
      idle({ phase: "PLAN", resume: { trigger: { type: "action", label: "Write the LLD" }, ...saved } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await waitFor(() => expect(handlers["session.discardResume"]).toHaveBeenCalledWith({}));
  });

  it("offers to send an interrupted message again", async () => {
    const view = idle({
      resume: { trigger: { type: "message", text: "Build a debate site", mode: "plan" }, ...saved },
    });
    const { handlers } = await openApp(view);
    const card = screen.getByRole("region", { name: "Interrupted message" });
    expect(within(card).getByText("Build a debate site")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Resume" }));

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({ message: "Build a debate site", mode: "plan" }),
    );
  });

  it("offers nothing in explain mode, which can't change anything", async () => {
    await openApp(
      idle({ chatMode: "explain", resume: { trigger: { type: "action", label: "Write the LLD" }, ...saved } }),
    );
    expect(screen.queryByRole("region", { name: "Interrupted message" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Resume/ })).toBeNull();
  });
});
