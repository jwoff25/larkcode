import type { ActionResult, HarnessView, SessionView } from "@larkcode/rpc";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { fakeSession, findPanel, harnessView, planChunk, result, sessionView } from "./test-fixtures.js";

const plan = { chunks: [planChunk("001", "approved")] };
const done = (overrides: Partial<HarnessView> = {}): SessionView =>
  sessionView(harnessView({ phase: "DONE", chunkId: null, presented: null, plan, ...overrides }));

async function openApp(view: SessionView, overrides: Parameters<typeof fakeSession>[0] = {}) {
  const session = fakeSession({
    "app.listRecentProjects": vi.fn(async () => [
      { path: view.projectRoot, name: view.projectName, openedAt: "2026-11-29T10:00:00.000Z" },
    ]),
    "app.openProject": vi.fn(async () => view),
    ...overrides,
  });
  render(<App client={session.client} />);
  fireEvent.click(await screen.findByRole("button", { name: /demo/ }));
  await findPanel("Chat");
  return session;
}

const card = () => screen.queryByRole("region", { name: "Next step" });
const closeButton = () => screen.queryByRole("button", { name: "Close" });

describe("closing the Done card", () => {
  it("hides the card without touching the session, and keeps it hidden when the project is opened again", async () => {
    const { handlers } = await openApp(done());
    expect(card()?.textContent).toContain("Every chunk is approved.");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(card()).toBeNull();
    expect(handlers["session.back"]).not.toHaveBeenCalled();

    cleanup();
    await openApp(done());
    expect(card()).toBeNull();
  });

  it("shows the card again when the next task is done", async () => {
    await openApp(done());
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    cleanup();
    const approve = vi.fn(async () => result(done()));
    await openApp(sessionView(harnessView({ quiz: { mode: "off", passThreshold: 0.8, rounds: [] } })), {
      "session.approve": approve,
    });
    expect(card()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => expect(card()?.textContent).toContain("Every chunk is approved."));
    expect(closeButton()).not.toBeNull();
  });

  it("has no close button while a chunk waits for a decision", async () => {
    await openApp(sessionView(harnessView()));
    expect(card()).not.toBeNull();
    expect(closeButton()).toBeNull();
  });
});

describe("the card while LarkCode works", () => {
  it("is one line, and has its actions again when the turn ends", async () => {
    let finish: (value: ActionResult) => void = () => {};
    const view = sessionView(harnessView());
    await openApp(view, { "session.chat": vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve))) });
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Message LarkCode" }), { target: { value: "why?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Stop" });
    expect(card()?.textContent).toContain("1 of ");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();

    finish(result(view));
    expect(await screen.findByRole("button", { name: "Approve" })).not.toBeNull();
  });
});
