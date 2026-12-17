import type { SessionView } from "@larkcode/rpc";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { SIDEBAR_PINNED_STORAGE_KEY } from "./side-bar.js";
import { fakeSession, harnessView, result, sessionView } from "./test-fixtures.js";

/** Opens the app on `first`; each chat message then answers with the next view in `then`. */
async function openApp(first: SessionView, then: SessionView[] = []) {
  const chat = vi.fn();
  for (const view of then) chat.mockImplementationOnce(async () => result(view));
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => first), "session.chat": chat });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await screen.findByRole("region", { name: "Chat" });
  return chat;
}

async function send(chat: ReturnType<typeof vi.fn>, calls: number) {
  fireEvent.change(screen.getByRole("textbox", { name: "Message LarkCode" }), { target: { value: "go" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(chat).toHaveBeenCalledTimes(calls));
}

function sidebar(): HTMLElement {
  return screen.getByRole("complementary", { name: "Sidebar" });
}

function state(): string | null {
  return sidebar().getAttribute("data-state");
}

function tab(name: string): HTMLElement {
  return within(screen.getByRole("navigation", { name: "Sidebar panels" })).getByRole("button", { name });
}

describe("the sidebar", () => {
  it("starts closed, with only its tabs showing, and no What's next", async () => {
    await openApp(sessionView());
    expect(state()).toBe("closed");
    expect(screen.queryByRole("region", { name: "LLD" })).toBeNull();
    expect(
      within(screen.getByRole("navigation", { name: "Sidebar panels" }))
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["LLD", "Description", "Quiz", "Manual tests", "History"]);
    expect(screen.queryByText("What's next")).toBeNull();
  });

  it("slides out over the code while a tab is hovered, and back once the pointer leaves", async () => {
    await openApp(sessionView());
    fireEvent.mouseEnter(sidebar());
    fireEvent.mouseEnter(tab("LLD"));
    await waitFor(() => expect(state()).toBe("peek"));
    expect(screen.getByRole("region", { name: "LLD" })).toBeTruthy();

    // Moving to another tab while it's out switches straight away.
    fireEvent.mouseEnter(tab("Description"));
    expect(screen.getByRole("region", { name: "Description" })).toBeTruthy();

    fireEvent.mouseLeave(sidebar());
    await waitFor(() => expect(state()).toBe("closed"));
  });

  it("stays out while the user types in it, even when the pointer leaves", async () => {
    await openApp(sessionView());
    fireEvent.mouseEnter(sidebar());
    fireEvent.mouseEnter(tab("Description"));
    await waitFor(() => expect(state()).toBe("peek"));
    const field = within(screen.getByRole("region", { name: "Description" })).getByRole("textbox");
    field.focus();

    fireEvent.mouseLeave(sidebar());
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(state()).toBe("peek");
  });

  it("opens in its own column when a tab is clicked, and closes from the same tab or the close button", async () => {
    await openApp(sessionView());
    fireEvent.click(tab("LLD"));
    expect(state()).toBe("open");
    expect(tab("LLD").getAttribute("aria-pressed")).toBe("true");

    // Hovering and leaving doesn't close an open sidebar.
    fireEvent.mouseEnter(tab("Description"));
    fireEvent.mouseLeave(sidebar());
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(state()).toBe("open");

    fireEvent.click(tab("LLD"));
    expect(state()).toBe("closed");

    fireEvent.click(tab("Description"));
    fireEvent.click(screen.getByRole("button", { name: "Close the sidebar" }));
    expect(state()).toBe("closed");
  });

  it("stays open in every project once pinned, until it's unpinned or closed", async () => {
    await openApp(sessionView());
    fireEvent.click(tab("LLD"));
    fireEvent.click(screen.getByRole("button", { name: "Keep the sidebar open" }));
    expect(state()).toBe("pinned");
    expect(localStorage.getItem(SIDEBAR_PINNED_STORAGE_KEY)).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Keep the sidebar open" }));
    expect(state()).toBe("open");
    expect(localStorage.getItem(SIDEBAR_PINNED_STORAGE_KEY)).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Keep the sidebar open" }));
    fireEvent.click(screen.getByRole("button", { name: "Close the sidebar" }));
    expect(state()).toBe("closed");
    expect(localStorage.getItem(SIDEBAR_PINNED_STORAGE_KEY)).toBe("false");
  });

  it("opens pinned when the window last kept it open", async () => {
    localStorage.setItem(SIDEBAR_PINNED_STORAGE_KEY, "true");
    await openApp(sessionView());
    expect(state()).toBe("pinned");
  });

  it("opens itself for the quiz and closes again once the quiz is done", async () => {
    const chat = await openApp(sessionView(), [
      sessionView(harnessView({ phase: "QUIZ" })),
      sessionView(harnessView({ phase: "AWAIT_DECISION", chunkId: "002" })),
    ]);
    expect(state()).toBe("closed");

    await send(chat, 1);
    await waitFor(() => expect(state()).toBe("open"));
    expect(screen.getByRole("region", { name: "Quiz" })).toBeTruthy();
    expect(tab("Quiz").getAttribute("data-attention")).toBe("true");

    await send(chat, 2);
    await waitFor(() => expect(state()).toBe("closed"));
  });

  it("opens itself for the manual tests and for approving the plan", async () => {
    const verify = sessionView(
      harnessView({ phase: "VERIFY", manualTests: { mode: "gated", note: null, tests: [], isWritten: false } }),
    );
    const chat = await openApp(sessionView(), [verify, sessionView(harnessView({ phase: "PLAN_REVIEW" }))]);
    await send(chat, 1);
    await waitFor(() => expect(state()).toBe("open"));
    expect(screen.getByRole("region", { name: "Manual tests" })).toBeTruthy();

    await send(chat, 2);
    await waitFor(() => expect(screen.getByRole("region", { name: "LLD" })).toBeTruthy());
    expect(state()).toBe("open");
  });

  it("stays open after the quiz when the user had opened it themselves", async () => {
    const chat = await openApp(sessionView(), [
      sessionView(harnessView({ phase: "QUIZ" })),
      sessionView(harnessView({ phase: "AWAIT_DECISION", chunkId: "002" })),
    ]);
    fireEvent.click(tab("LLD"));
    await send(chat, 1);
    await waitFor(() => expect(screen.getByRole("region", { name: "Quiz" })).toBeTruthy());

    await send(chat, 2);
    await waitFor(() => expect(screen.getByRole("region", { name: "Description" })).toBeTruthy());
    expect(state()).toBe("open");
  });
});
