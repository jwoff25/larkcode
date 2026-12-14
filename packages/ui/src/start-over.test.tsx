import type { SessionView } from "@larkcode/rpc";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { goBackTargets } from "./panels/plan-panel.js";
import { startOverTargets } from "./start-over.js";
import { fakeSession, harnessView, planChunk, result, sessionView } from "./test-fixtures.js";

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
  return session;
}

describe("startOverTargets", () => {
  it("offers nothing before there is a task", () => {
    expect(startOverTargets(harnessView({ phase: "SPEC" }))).toEqual([]);
    expect(startOverTargets(harnessView({ phase: "INIT" }))).toEqual([]);
  });

  it("never offers the place the session already is", () => {
    expect(startOverTargets(harnessView({ phase: "AWAIT_DECISION" }))).toEqual(["plan", "spec", "fresh"]);
    expect(startOverTargets(harnessView({ phase: "PLAN_REVIEW" }))).toEqual(["spec", "fresh"]);
    expect(startOverTargets(harnessView({ phase: "SPEC_REVIEW", plan: { chunks: [] } }))).toEqual(["fresh"]);
  });
});

describe("goBackTargets", () => {
  it("lists the chunks already shown before the current one", () => {
    const plan = { chunks: [planChunk("001", "approved"), planChunk("002", "skipped"), planChunk("003", "presented")] };
    expect([...goBackTargets(harnessView({ phase: "AWAIT_DECISION", chunkId: "003", plan }))]).toEqual(["001"]);
    expect([...goBackTargets(harnessView({ phase: "DONE", chunkId: null, plan }))]).toEqual(["001", "003"]);
    expect([...goBackTargets(harnessView({ phase: "PLAN_REVIEW", chunkId: null, plan }))]).toEqual([]);
  });
});

describe("starting over in the app", () => {
  it("asks to confirm, then starts over from the plan", async () => {
    const restart = vi.fn(async () =>
      result(sessionView(harnessView({ phase: "PLAN_REVIEW", chunkId: null, presented: null }))),
    );
    const { handlers } = await openApp(
      sessionView(harnessView({ quiz: { mode: "off", passThreshold: 0.8, rounds: [] } })),
      {
        "session.restart": restart,
      },
    );

    fireEvent.click(await screen.findByRole("button", { name: "Start over…" }));
    fireEvent.click(screen.getByRole("button", { name: "From the plan" }));
    expect(screen.getByText(/waits at the plan's review/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));

    await waitFor(() => expect(handlers["session.restart"]).toHaveBeenCalledWith({ to: "plan" }));
    expect(await screen.findByRole("button", { name: "Approve plan" })).toBeTruthy();
  });
});
