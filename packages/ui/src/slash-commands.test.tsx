import type { ActionResult, MethodHandlers, SessionView } from "@larkcode/rpc";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { chatTurn, fakeSession, findPanel, harnessView, result, sessionView } from "./test-fixtures.js";

afterEach(() => localStorage.clear());

const idle = (overrides: Parameters<typeof harnessView>[0] = {}) =>
  sessionView(harnessView({ phase: "SPEC", presented: null, chunkId: null, request: null, quiz: null, ...overrides }));

async function openApp(view: SessionView, overrides: Partial<MethodHandlers> = {}) {
  const session = fakeSession({
    "app.currentProject": vi.fn(async () => view),
    "session.getView": vi.fn(async () => view),
    ...overrides,
  });
  render(<App client={session.client} />);
  await findPanel("Chat");
  return session;
}

const box = () => screen.getByRole("textbox", { name: "Message LarkCode" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const press = (key: string) => fireEvent.keyDown(box(), { key });
const selected = () => screen.getByRole("option", { selected: true }).textContent;

describe("slash commands in the chat box", () => {
  it("compacts on /compact, with what to keep, and sends no message", async () => {
    const { handlers } = await openApp(idle());

    type("/compact the API names");
    press("Enter");

    await waitFor(() => expect(handlers["session.compactChat"]).toHaveBeenCalledWith({ focus: "the API names" }));
    expect(handlers["session.chat"]).not.toHaveBeenCalled();
    expect(box().value).toBe("");
  });

  it("lists the commands on a slash, and runs the one chosen with the arrows", async () => {
    const { handlers } = await openApp(idle());

    type("/");
    expect(selected()).toContain("/compact");
    press("ArrowDown");
    expect(selected()).toContain("/clear");
    expect(box().getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { selected: true }).id);
    press("Enter");

    await waitFor(() => expect(handlers["session.clearChat"]).toHaveBeenCalled());
    expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull();
  });

  it("completes with Tab, closes on Escape and runs a clicked command", async () => {
    const { handlers } = await openApp(idle());

    type("/comp");
    press("Tab");
    expect(box().value).toBe("/compact ");
    type("/comp");
    press("Escape");
    expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull();
    type("/compa");
    fireEvent.click(screen.getByRole("option", { name: /compact/ }));

    await waitFor(() => expect(handlers["session.compactChat"]).toHaveBeenCalledWith({}));
  });

  it("fills in a half-typed command that moves the session, and runs it on the next Enter", async () => {
    const { handlers } = await openApp(sessionView(harnessView({ phase: "AWAIT_DECISION" })));

    type("/app");
    press("Enter");
    expect(box().value).toBe("/approve");
    expect(handlers["session.approve"]).not.toHaveBeenCalled();
    press("Enter");

    await waitFor(() => expect(handlers["session.approve"]).toHaveBeenCalled());
  });

  it("asks why on /reject, and takes the reason typed after it", async () => {
    const { handlers } = await openApp(sessionView(harnessView({ phase: "AWAIT_DECISION" })));

    type("/reject");
    press("Enter");
    expect(await screen.findByLabelText("Why reject it? (optional)")).toBeTruthy();
    expect(handlers["session.reject"]).not.toHaveBeenCalled();
    type("/reject too complex");
    press("Enter");

    await waitFor(() =>
      expect(handlers["session.reject"]).toHaveBeenCalledWith({ reason: "too complex", discardEdits: false }),
    );
  });

  it("switches the mode and sends the message after it in that mode", async () => {
    const { handlers } = await openApp(idle(), {
      "session.setChatMode": vi.fn(async () => result(idle({ chatMode: "plan" }))),
    });

    type("/plan build a todo app");
    press("Enter");

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({ message: "build a todo app", mode: "plan" }),
    );
    expect(handlers["session.setChatMode"]).toHaveBeenCalledWith({ mode: "plan" });
  });

  it("asks before /new throws the task away", async () => {
    const { handlers } = await openApp(sessionView(harnessView({ phase: "AWAIT_DECISION" })));

    type("/new");
    press("Enter");
    const card = await screen.findByRole("region", { name: "Start fresh" });
    expect(handlers["session.restart"]).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole("button", { name: "Start fresh" }));

    await waitFor(() => expect(handlers["session.restart"]).toHaveBeenCalledWith({ to: "fresh" }));
  });

  it("opens Settings and the context window's numbers", async () => {
    await openApp(idle());

    type("/context");
    press("Enter");
    expect(await screen.findByRole("region", { name: "Context window" })).toBeTruthy();
    type("/settings");
    press("Enter");
    expect(await screen.findByRole("dialog", { name: /Settings/ })).toBeTruthy();
  });

  it("says why a command can't run and keeps it in the box, but sends what only looks like one", async () => {
    const { handlers } = await openApp(idle());

    type("/compcat");
    press("Enter");
    expect(screen.getByText("There's no /compcat command. Type / to see them all.")).toBeTruthy();
    expect(box().value).toBe("/compcat");
    type("/usr/bin/env fails");
    expect(screen.queryByText(/There's no/)).toBeNull();
    press("Enter");

    await waitFor(() =>
      expect(handlers["session.chat"]).toHaveBeenCalledWith({ message: "/usr/bin/env fails", mode: "code" }),
    );
  });

  it("queues /compact while LarkCode works, and runs it as a command once it is free", async () => {
    let finish: (value: ActionResult) => void = () => {};
    const { handlers } = await openApp(idle(), {
      "session.chat": vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve))),
    });
    type("Hello");
    press("Enter");
    await screen.findByRole("button", { name: "Stop" });

    type("/compact");
    press("Enter");
    const queue = screen.getByRole("region", { name: "Queued messages" });
    fireEvent.click(within(queue).getByRole("button", { name: "Queued messages (1)" }));
    expect(within(queue).getByText("/compact")).toBeTruthy();
    expect(handlers["session.compactChat"]).not.toHaveBeenCalled();
    finish(result(idle()));

    await waitFor(() => expect(handlers["session.compactChat"]).toHaveBeenCalledWith({}));
    expect(handlers["session.chat"]).toHaveBeenCalledTimes(1);
  });

  it("puts the messages before /clear out of the way until asked for", async () => {
    const cleared = chatTurn({
      id: "t2",
      trigger: { type: "action", label: "Clear the conversation" },
      route: "context",
      startsOver: true,
      reply: ["Cleared."],
    });
    await openApp(idle({ chat: [chatTurn(), cleared] }));

    expect(screen.queryByText("Add a sum function")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 earlier message" }));
    expect(screen.getByText("Add a sum function")).toBeTruthy();
  });
});
