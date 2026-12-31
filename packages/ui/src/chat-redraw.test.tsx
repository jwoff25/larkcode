import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { Markdown } from "./chat/markdown.js";
import { chatTurn, fakeSession, findPanel, harnessView, sessionView } from "./test-fixtures.js";

// Every saved reply is drawn with `Markdown`, so its calls show which turns were drawn again.
vi.mock(import("./chat/markdown.js"), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, Markdown: vi.fn(original.Markdown) };
});

const SAVED_REPLY = "A saved reply.";
const OFFER_REPLY = "This looks big.";

const view = sessionView(
  harnessView({
    phase: "SPEC",
    presented: null,
    chunkId: null,
    chat: [
      chatTurn({ id: "t1", reply: [SAVED_REPLY] }),
      chatTurn({ id: "t2", reply: [OFFER_REPLY], offer: { status: "open", request: "Add search" } }),
    ],
  }),
);

const drawsOf = (reply: string): number =>
  vi.mocked(Markdown).mock.calls.filter(([props]) => props.text === reply).length;

const messageBox = () => screen.getByRole("textbox", { name: "Message LarkCode" });

async function openChat(overrides: Parameters<typeof fakeSession>[0] = {}) {
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => view), ...overrides });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await findPanel("Chat");
  await screen.findByText(SAVED_REPLY);
  vi.mocked(Markdown).mockClear();
  return session;
}

beforeEach(() => localStorage.clear());

it("doesn't draw the saved turns again while the user types", async () => {
  await openChat();

  fireEvent.change(messageBox(), { target: { value: "h" } });
  fireEvent.change(messageBox(), { target: { value: "hi" } });

  expect(messageBox()).toHaveProperty("value", "hi");
  expect(drawsOf(SAVED_REPLY)).toBe(0);
});

it("draws only the turn with an open offer again when a step starts, and not for its live thinking", async () => {
  const { server } = await openChat({ "session.chat": vi.fn(() => new Promise<never>(() => {})) });
  const offer = screen.getByRole("button", { name: "Draft a full plan" });
  expect(offer).toHaveProperty("disabled", false);

  fireEvent.change(messageBox(), { target: { value: "hi" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(offer).toHaveProperty("disabled", true));
  const offerDraws = drawsOf(OFFER_REPLY);
  server.notify("session.reasoning", { delta: "Hmm." });
  await screen.findByRole("button", { name: /Thinking…/ });

  expect(drawsOf(SAVED_REPLY)).toBe(0);
  expect(drawsOf(OFFER_REPLY)).toBe(offerDraws);
});
