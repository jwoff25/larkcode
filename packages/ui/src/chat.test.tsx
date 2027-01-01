import type { ActionResult, BigRequestView, MethodHandlers, SessionView } from "@larkcode/rpc";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { composerPlaceholder } from "./chat/chat-panel.js";
import { parseBlocks } from "./chat/markdown.js";
import { formatElapsed } from "./chat/turn-view.js";
import {
  chatTurn,
  fakeSession,
  findPanel,
  harnessView,
  planChunk,
  result,
  sessionView,
  userError,
} from "./test-fixtures.js";
import { CHAT_MAX_WIDTH, CHAT_MIN_WIDTH, clampChatWidth } from "./workspace.js";

afterEach(() => localStorage.clear());

const idle = (overrides: Parameters<typeof harnessView>[0] = {}) =>
  sessionView(harnessView({ phase: "SPEC", presented: null, chunkId: null, request: null, quiz: null, ...overrides }));

async function openApp(view: SessionView, overrides: Partial<MethodHandlers> = {}) {
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => view), ...overrides });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await findPanel("Chat");
  return session;
}

const messageBox = () => screen.getByRole("textbox", { name: "Message LarkCode" });

/** The queue above the chat box, opened to list its messages. */
function openQueue(): HTMLElement {
  const queue = screen.getByRole("region", { name: "Queued messages" });
  fireEvent.click(within(queue).getByRole("button", { name: /^Queued messages/ }));
  return queue;
}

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

  it("spellchecks what the user types in the message box", async () => {
    await openApp(idle());

    expect(messageBox().getAttribute("spellcheck")).toBe("true");
  });

  it("shows the lines a message asked about, opening to the code", async () => {
    const code = { file: "src/sum.js", range: { startLine: 1, endLine: 2 }, view: "diff" as const, text: "+a\n+b" };
    await openApp(idle({ chat: [chatTurn({ trigger: { type: "message", text: "Why?", mode: "code", code } })] }));

    const turn = screen.getByRole("article", { name: "Your message" });
    const chip = within(turn).getByText("Lines 1–2 of src/sum.js");
    expect(within(turn).getByText("+a +b", { normalizer: (t) => t.replace(/\s+/g, " ") })).toBeTruthy();
    expect(chip.closest("details")?.open).toBe(false);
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
    expect(screen.queryByRole("button", { name: "Do it in one chunk" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Draft a full plan" }));

    await waitFor(() => expect(handlers["session.takeOffer"]).toHaveBeenCalledWith({ turnId: "t1", choice: "plan" }));
  });

  it("asks one chunk or split by feature when the size is unclear, and sends the choice", async () => {
    const offer = chatTurn({ route: "offer", offer: { request: "Tidy the site", status: "open", size: "unsure" } });
    const { handlers } = await openApp(idle({ chat: [offer] }));
    expect(screen.getByRole("button", { name: "Split into chunks by feature" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Do it in one chunk" }));

    await waitFor(() =>
      expect(handlers["session.takeOffer"]).toHaveBeenCalledWith({ turnId: "t1", choice: "one-chunk" }),
    );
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

  it("shows each sub-step of the turn in progress on its own line, updated in place, with a timer while it runs", async () => {
    let finish: (value: ActionResult) => void = () => {};
    const chat = vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve)));
    const { server } = await openApp(idle(), { "session.chat": chat });

    fireEvent.change(messageBox(), { target: { value: "approve it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const live = await screen.findByRole("article", { name: "Your message" });
    server.notify("session.progress", { key: "check:1", message: "Running `npm test` (test)..." });
    server.notify("session.progress", { key: "model:2", message: "Waiting for the chunker (qwen3.8-max)..." });
    server.notify("session.progress", {
      key: "model:2",
      message: "Chunker (qwen3.8-max) is writing its answer: 1,200 characters so far",
    });
    server.notify("session.progress", { key: "check:1", message: "`npm test` passed in 12s", done: true });

    await waitFor(() => expect(within(live).getAllByRole("listitem")[0]?.textContent).toBe("npm test passed in 12s"));
    const lines = within(live).getAllByRole("listitem");
    expect(lines.map((line) => line.textContent)).toEqual([
      "npm test passed in 12s",
      expect.stringMatching(/^Chunker \(qwen3\.8-max\) is writing its answer: 1,200 characters so far\d+s$/),
    ]);
    // Only the step still running has a timer.
    expect(lines[0]?.className).not.toContain("is-running");
    expect(lines[1]?.className).toContain("is-running");
    finish(result(idle()));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Your message" })).toBeNull());
  });

  it("shows notes as text between groups of steps, live and in the saved turn", async () => {
    let finish: (value: ActionResult) => void = () => {};
    const chat = vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve)));
    const { server } = await openApp(idle(), { "session.chat": chat });
    const note = "The install fails here too, so I'm asking the chunker to fix the dependencies.";

    fireEvent.change(messageBox(), { target: { value: "approve it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const live = await screen.findByRole("article", { name: "Your message" });
    server.notify("session.progress", { key: "check:1", message: "`npm install` failed in 3s", done: true });
    server.notify("session.progress", { key: "note-1", message: note, done: true, note: true });
    server.notify("session.progress", { key: "model:2", message: "Waiting for the chunker (qwen3.8-max)..." });

    await within(live).findByText(note);
    // The note is text, not a step: two groups of one step each, with the note between them.
    expect(within(live).getAllByRole("listitem")).toHaveLength(2);
    expect(within(live).getAllByRole("button", { name: /1 step/ })).toHaveLength(2);

    finish(
      result(
        idle({
          chat: [
            chatTurn({
              trigger: { type: "message", text: "approve it", mode: "code" },
              steps: [
                { kind: "step", text: "`npm install` failed in 3s" },
                { kind: "note", text: note },
                { kind: "step", text: "Chunker answered in 9s" },
              ],
            }),
          ],
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    const saved = screen.getAllByRole("article", { name: "Your message" }).at(-1);
    if (!saved) throw new Error("no saved turn");
    expect(within(saved).getByText(note)).toBeTruthy();
    // Saved step groups start collapsed; the note stays visible.
    expect(within(saved).getAllByRole("button", { name: /1 step/ })).toHaveLength(2);
    expect(within(saved).queryAllByRole("listitem")).toHaveLength(0);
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

    const queue = openQueue();
    expect(
      within(queue)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["second", "third"]);
    expect(within(queue).getByText("Queued messages (2)")).toBeTruthy();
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

  it("scrolls to a message as it is queued, in the area above the chat box that scrolls in a short window", async () => {
    // jsdom has no scrollIntoView.
    const scrollIntoView = vi.fn(function (this: Element) {
      return this;
    });
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: scrollIntoView, configurable: true });
    try {
      await openApp(idle(), { "session.chat": vi.fn(() => new Promise<ActionResult>(() => {})) });
      fireEvent.change(messageBox(), { target: { value: "first" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await screen.findByRole("button", { name: "Stop" });
      fireEvent.change(messageBox(), { target: { value: "second" } });
      fireEvent.keyDown(messageBox(), { key: "Enter" });

      const shown = screen.getByRole("region", { name: "Queued messages" });
      expect(scrollIntoView.mock.contexts).toContain(shown);
      const queue = openQueue();
      fireEvent.change(messageBox(), { target: { value: "third" } });
      fireEvent.keyDown(messageBox(), { key: "Enter" });
      expect(scrollIntoView.mock.contexts).toContain(within(queue).getAllByRole("listitem")[1]);
      const pending = queue.closest(".chat-pending");
      expect(pending).not.toBeNull();
      expect(pending?.contains(messageBox())).toBe(false);
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("shows only how many messages are queued until the list is opened, and closes it again", async () => {
    await openApp(idle(), { "session.chat": vi.fn(() => new Promise<ActionResult>(() => {})) });
    fireEvent.change(messageBox(), { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Stop" });
    fireEvent.change(messageBox(), { target: { value: "second" } });
    fireEvent.keyDown(messageBox(), { key: "Enter" });

    const toggle = screen.getByRole("button", { name: "Queued messages (1)" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("second")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("second")).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.queryByText("second")).toBeNull();
  });

  it("shows a queued message as one line that opens to what it carries", async () => {
    await openApp(idle(), { "session.chat": vi.fn(() => new Promise<ActionResult>(() => {})) });
    fireEvent.change(messageBox(), { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Stop" });
    fireEvent.change(screen.getByLabelText("Choose files to attach"), {
      target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] },
    });
    await screen.findByRole("list", { name: "Attached files" });
    fireEvent.change(messageBox(), { target: { value: "use these notes" } });
    fireEvent.keyDown(messageBox(), { key: "Enter" });

    const queue = openQueue();
    const line = within(queue).getByRole("button", { name: /use these notes/ });
    expect(line.textContent).toContain("notes.txt");
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(within(queue).queryByRole("list", { name: "Attached files" })).toBeNull();

    fireEvent.click(line);
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(within(queue).getByRole("list", { name: "Attached files" }).textContent).toContain("notes.txt");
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
    const queue = openQueue();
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

    const queue = await screen.findByText(/Queued messages \(1\) · paused/);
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
    await screen.findByText(/Queued messages \(1\) · paused/);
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

  it("keeps the position and the label together, apart from the chunk's title, which is shown in full", async () => {
    await openApp(sessionView());
    const card = screen.getByRole("region", { name: "Next step" });
    const heading = within(card).getByText("1 of 2").parentElement;
    // The heading group never wraps; the title sits beside it and takes whatever room is left.
    expect(heading?.classList.contains("decision-heading")).toBe(true);
    expect(within(heading as HTMLElement).getByText("Your decision")).toBeTruthy();
    const title = within(card).getByText("Chunk 001 title");
    expect(heading?.contains(title)).toBe(false);
    expect(title.parentElement).toBe(heading?.parentElement);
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

  it("throws the saved work away on Start over, and runs the step from its beginning", async () => {
    const { handlers } = await openApp(
      idle({ phase: "PLAN", resume: { trigger: { type: "action", label: "Write the LLD" }, ...saved } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await waitFor(() => expect(handlers["session.discardResume"]).toHaveBeenCalledWith({}));
    await waitFor(() => expect(handlers["session.plan"]).toHaveBeenCalledWith({}));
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

  it("sends an interrupted message's files again with it", async () => {
    const notes = { kind: "text" as const, id: `${"c".repeat(64)}.txt`, name: "notes.md", bytes: 12 };
    const view = idle({
      resume: { trigger: { type: "message", text: "Build it", mode: "code", attachments: [notes] }, ...saved },
    });
    const { handlers } = await openApp(view);
    const card = screen.getByRole("region", { name: "Interrupted message" });
    expect(within(card).getByText("notes.md")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Resume" }));

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({
        message: "Build it",
        mode: "code",
        attachments: [notes],
      }),
    );
  });

  it("sends an interrupted message's selected lines again with it", async () => {
    const code = {
      file: "src/sum.js",
      range: { startLine: 2, endLine: 2 },
      view: "file" as const,
      text: "  return a + b;",
    };
    const view = idle({
      resume: { trigger: { type: "message", text: "Why?", mode: "explain", code }, ...saved },
    });
    const { handlers } = await openApp(view);
    const card = screen.getByRole("region", { name: "Interrupted message" });
    expect(within(card).getByText("Line 2 of src/sum.js")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Resume" }));

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({ message: "Why?", mode: "explain", code }),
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

describe("attachments", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const pngFile = (name: string) => new File([Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0))], name);
  const textFile = (name: string, text: string) => new File([text], name, { type: "text/plain" });
  const attachedFiles = () => screen.queryByRole("list", { name: "Attached files" });
  const pick = (...files: File[]) =>
    fireEvent.change(screen.getByLabelText("Choose files to attach"), { target: { files } });

  it("attaches picked images and text files, shows them in the chat box, and sends them with the message", async () => {
    const { handlers } = await openApp(idle());

    pick(pngFile("screen.png"), textFile("notes.txt", "two constants"));

    const chips = await screen.findByRole("list", { name: "Attached files" });
    expect(within(chips).getByRole("img", { name: "screen.png" }).getAttribute("src")).toBe(
      `data:image/png;base64,${PNG}`,
    );
    expect(within(chips).getByText("notes.txt")).toBeTruthy();
    expect(messageBox().getAttribute("placeholder")).toBe("Say what to do with the attached files…");
    fireEvent.change(messageBox(), { target: { value: "build this" } });
    fireEvent.keyDown(messageBox(), { key: "Enter" });

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({
        message: "build this",
        mode: "code",
        attachments: [
          { name: "screen.png", data: PNG },
          { name: "notes.txt", data: btoa("two constants") },
        ],
      }),
    );
    await waitFor(() => expect(attachedFiles()).toBeNull());
  });

  it("refuses a file that is neither an image nor text, and lets an attached file be removed", async () => {
    await openApp(idle());

    pick(new File([new Uint8Array([0, 255, 1])], "app.bin"), textFile("a.txt", "a"));

    expect((await screen.findByText(/Can't attach `app.bin`/)).closest("[role=alert]")).toBeTruthy();
    const chips = await screen.findByRole("list", { name: "Attached files" });
    expect(within(chips).getByText("a.txt")).toBeTruthy();
    fireEvent.click(within(chips).getByRole("button", { name: "Remove a.txt" }));
    expect(attachedFiles()).toBeNull();
  });

  it("attaches a pasted image, but pastes copied text as text", async () => {
    await openApp(idle());

    fireEvent.paste(messageBox(), {
      clipboardData: { files: [pngFile("image.png")], types: ["Files", "text/plain"], getData: () => "x" },
    });
    expect(attachedFiles()).toBeNull();

    fireEvent.paste(messageBox(), { clipboardData: { files: [pngFile("image.png")], types: ["Files"] } });

    expect(within(await screen.findByRole("list", { name: "Attached files" })).getByText("image.png")).toBeTruthy();
  });

  it("attaches files dropped on the chat", async () => {
    await openApp(idle());
    const chat = screen.getByRole("region", { name: "Chat" });

    fireEvent.dragOver(chat, { dataTransfer: { types: ["Files"], files: [] } });
    expect(screen.getByText("Drop images or text files to attach them")).toBeTruthy();
    fireEvent.drop(chat, { dataTransfer: { types: ["Files"], files: [textFile("log.txt", "boom")] } });

    expect(within(await screen.findByRole("list", { name: "Attached files" })).getByText("log.txt")).toBeTruthy();
    expect(screen.queryByText("Drop images or text files to attach them")).toBeNull();
  });

  it("shows a sent message's files, fetching an image's thumbnail from the project", async () => {
    const image = {
      kind: "image" as const,
      id: `${"a".repeat(64)}.png`,
      name: "bug.png",
      mediaType: "image/png" as const,
      bytes: 70,
    };
    const sent = chatTurn({ trigger: { type: "message", text: "Why?", mode: "code", attachments: [image] } });
    const { handlers } = await openApp(idle({ chat: [sent] }), {
      "session.readAttachment": vi.fn(async () => ({ mediaType: "image/png" as const, data: PNG })),
    });

    const turn = screen.getByRole("article", { name: "Your message" });
    const thumbnail = await within(turn).findByRole("img", { name: "bug.png" });
    expect(thumbnail.getAttribute("src")).toBe(`data:image/png;base64,${PNG}`);
    expect(handlers["session.readAttachment"]).toHaveBeenCalledWith({ attachment: image });
  });
});

describe("questions about the user's edits", () => {
  const ambiguous = (guess: "style" | null) => ({
    category: "ambiguous" as const,
    hunks: ["h1"],
    summary: "Adds a comment to sum.",
    confidence: 0.4,
    question: "Is this a note for later chunks?",
    guess:
      guess === null
        ? null
        : { category: guess, hunks: ["h1"], summary: "Adds a comment.", confidence: 0.4, convention: "Comment." },
  });
  const reviewing = (guess: "style" | null = "style", overrides: Parameters<typeof harnessView>[0] = {}) =>
    sessionView(
      harnessView({
        phase: "RECONCILE",
        pendingReviewItems: [1],
        review: {
          chunkId: "001",
          appliedSha: "b".repeat(40),
          editsSha: "c".repeat(40),
          hunks: [{ id: "h1", file: "src/sum.js", patch: "@@ -1 +1 @@\n-}\n+} // sum\n" }],
          items: [ambiguous(guess)],
        },
        ...overrides,
      }),
    );
  const chat = () => screen.getByRole("region", { name: "Chat" });
  const card = () => within(chat()).getByRole("region", { name: "Question about your edits" });

  it("asks in the chat with the kinds of edit as choices, LarkCode's guess first, and answers with one", async () => {
    const { handlers } = await openApp(reviewing());

    const question = within(chat()).getByRole("region", { name: "Question about your edits" });
    expect(within(question).getByText("Is this a note for later chunks?")).toBeTruthy();
    const options = within(question)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(options.slice(1)).toEqual([
      "1A style preferenceLarkCode's guess",
      "2Unfinished work",
      "3A bug",
      "4Work from a later chunk",
      "5A change of direction",
      "Other (say it in your own words)",
    ]);
    fireEvent.click(within(question).getByRole("button", { name: "A bug" }));

    await waitFor(() =>
      expect(handlers["session.answerReviewItem"]).toHaveBeenCalledWith({ item: 1, category: "bug" }),
    );
  });

  it("shows the edit on request", async () => {
    await openApp(reviewing());

    expect(within(card()).queryByText(/\/\/ sum/)).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "Show the edit (src/sum.js)" }));
    expect(within(card()).getByText(/\/\/ sum/)).toBeTruthy();
  });

  it("only offers work from a later chunk while one is still to do", async () => {
    await openApp(reviewing(null, { plan: { chunks: [planChunk("001", "presented")] } }));

    expect(within(card()).queryByRole("button", { name: "Work from a later chunk" })).toBeNull();
    expect(within(card()).getByRole("button", { name: "A style preference" })).toBeTruthy();
  });

  it("takes the user's own answer in the chat box after Other, and sends it instead of a message", async () => {
    const { handlers } = await openApp(reviewing());

    fireEvent.click(within(card()).getByRole("button", { name: "Other (say it in your own words)" }));
    const box = screen.getByRole("textbox", { name: "Your answer" });
    expect(box.getAttribute("placeholder")).toBe("Say what this edit is, in your own words…");
    expect(screen.getByRole("button", { name: "Send answer" })).toHaveProperty("disabled", true);
    fireEvent.change(box, { target: { value: "  A reminder to finish the docs later.  " } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() =>
      expect(handlers["session.answerReviewItem"]).toHaveBeenCalledWith({
        item: 1,
        text: "A reminder to finish the docs later.",
      }),
    );
    expect(handlers["session.chat"]).not.toHaveBeenCalled();
  });

  it("goes back to an ordinary chat box on Escape or when the user takes the answer back", async () => {
    await openApp(reviewing());

    fireEvent.click(within(card()).getByRole("button", { name: "Other (say it in your own words)" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Your answer" }), { key: "Escape" });
    expect(messageBox()).toBeTruthy();

    fireEvent.click(within(card()).getByRole("button", { name: "Other (say it in your own words)" }));
    fireEvent.click(screen.getByRole("button", { name: "Don't answer in the chat box" }));
    expect(messageBox()).toBeTruthy();
  });
});

describe("a fix that gets a chunk of its own", () => {
  const fix = { id: "fix-1", title: "Fix the footer", place: null, asksPlace: true, isPlanned: false } as const;

  it("asks whether it comes next or last, and leaves Approve available meanwhile", async () => {
    const placed = sessionView(harnessView({ waitingFixes: [{ ...fix, place: "next", asksPlace: false }] }));
    const placeFix = vi.fn(async () => result(placed));
    await openApp(sessionView(harnessView({ waitingFixes: [fix] })), { "session.placeFix": placeFix });

    const card = await screen.findByRole("region", { name: "Where should this fix go: Fix the footer" });
    expect((screen.getByRole("button", { name: /^Approve/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(card).getByRole("button", { name: /Next chunk/ }));

    await waitFor(() => expect(screen.queryByText("Where should this fix go?")).toBeNull());
    expect(placeFix).toHaveBeenCalledWith({ fixId: "fix-1", place: "next" });
  });
});

describe("a big request made while a plan is being delivered", () => {
  const big: BigRequestView = {
    id: "big-1",
    title: "Profile pages",
    request: "add public profile pages",
    attachments: ["sketch.png"],
    suggested: "next-plan",
    state: "undecided",
    addition: null,
    problem: null,
  };

  it("asks where it goes, with the suggestion first, and leaves Approve available meanwhile", async () => {
    const changeRequest = vi.fn(async () => result(sessionView(harnessView())));
    await openApp(sessionView(harnessView({ bigRequests: [big] })), { "session.changeRequest": changeRequest });

    const card = await screen.findByRole("region", { name: /^Add this to the current plan.*Profile pages$/ });
    expect((screen.getByRole("button", { name: /^Approve/ }) as HTMLButtonElement).disabled).toBe(false);
    const [first, second] = within(card).getAllByRole("button");
    expect(first?.textContent).toContain("Queue as the next plan (suggested)");
    fireEvent.click(second as HTMLElement);

    await waitFor(() => expect(screen.queryByRole("region", { name: /^Add this to the current plan/ })).toBeNull());
    expect(changeRequest).toHaveBeenCalledWith({ id: "big-1", change: { type: "place", place: "this-plan" } });
  });

  it("offers to start the next plan once this one is done, and not before", async () => {
    const next = { ...big, state: "next-plan" as const };
    const { handlers, server } = await openApp(sessionView(harnessView({ bigRequests: [next] })));
    expect(screen.queryByText("Start the next plan?")).toBeNull();

    const done = harnessView({ phase: "DONE", chunkId: null, presented: null, bigRequests: [next] });
    act(() => server.notify("session.updated", { view: sessionView(done) }));
    const card = await screen.findByRole("region", { name: "Start the next plan?: Profile pages" });
    fireEvent.click(within(card).getByRole("button", { name: "Start next plan" }));
    await waitFor(() => expect(handlers["session.startNextPlan"]).toHaveBeenCalledWith({ id: "big-1" }));
  });

  it("puts the card away with Not yet, and keeps the plan up next", async () => {
    const done = { phase: "DONE", chunkId: null, presented: null } as const;
    await openApp(sessionView(harnessView({ ...done, bigRequests: [{ ...big, state: "next-plan" }] })));
    fireEvent.click(await screen.findByRole("button", { name: "Not yet" }));
    expect(screen.queryByText("Start the next plan?")).toBeNull();
    expect(localStorage.length).toBeGreaterThan(0);
  });
});
