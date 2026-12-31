import type { ContextUsageView } from "@larkcode/rpc";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { fakeSession, findPanel, harnessView, sessionView } from "./test-fixtures.js";

const planner = {
  role: "planner" as const,
  model: "anthropic:claude-sonnet-5-6",
  promptTokens: 34_000,
  maxContext: 200_000,
  isEstimate: false,
};
const usage = (overrides: Partial<ContextUsageView> = {}): ContextUsageView => ({
  chat: planner,
  byRole: [planner],
  conversation: { summarizedTurns: 0, recentTurns: 4 },
  ...overrides,
});

async function openWith(view: ContextUsageView) {
  const session = fakeSession({
    "app.currentProject": vi.fn(async () => sessionView(harnessView())),
    "session.contextUsage": vi.fn(async () => view),
  });
  render(<App client={session.client} />);
  await findPanel("Chat");
}

describe("the context meter", () => {
  it("shows how full the window was, and the numbers when opened", async () => {
    await openWith(usage());

    const button = await screen.findByRole("button", { name: "Context window 17% full" });
    fireEvent.click(button);

    const details = screen.getByRole("region", { name: "Context window" });
    expect(details.textContent).toContain("34k of 200k tokens to claude-sonnet-5-6");
    expect(within(details).getByRole("rowheader", { name: "planner" })).toBeTruthy();
    fireEvent.keyDown(details, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Context window" })).toBeNull();
  });

  it("tells the chat's share apart from the other roles' requests", async () => {
    const chunker = { ...planner, role: "chunker" as const, promptTokens: 60_000 };
    await openWith(usage({ byRole: [planner, chunker] }));

    fireEvent.click(await screen.findByRole("button", { name: "Context window 17% full" }));

    const details = screen.getByRole("region", { name: "Context window" });
    expect(details.textContent).toContain("This chat: 17% full.");
    const roles = within(details).getByRole("table", { name: /Each role's latest request/ });
    expect(roles.textContent).toContain(
      "Every request has a window of its own, so these don't add up to the chat's 17%.",
    );
    expect(within(roles).getByRole("row", { name: /chunker.*30%/ })).toBeTruthy();
  });

  it("says when older messages are sent as a summary, and warns when nearly full", async () => {
    await openWith(
      usage({
        chat: { ...planner, promptTokens: 190_000, isEstimate: true },
        conversation: { summarizedTurns: 9, recentTurns: 5 },
      }),
    );

    const button = await screen.findByRole("button", { name: "Context window 95% full" });
    expect(button.className).toContain("is-full");
    fireEvent.click(button);
    const details = screen.getByRole("region", { name: "Context window" });
    expect(details.textContent).toContain("about 190k of 200k tokens");
    expect(details.textContent).toContain("The oldest 9 of this task's 14 exchanges are sent as a summary.");
  });

  it("isn't there before the first message", async () => {
    await openWith(usage({ chat: null, byRole: [] }));

    await screen.findByRole("button", { name: /Send/ });
    expect(screen.queryByRole("button", { name: /Context window/ })).toBeNull();
  });
});
