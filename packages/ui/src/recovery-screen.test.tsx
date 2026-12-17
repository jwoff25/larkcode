import type { MethodHandlers, RecoveryView, SessionView } from "@larkcode/rpc";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { fakeSession, harnessView, result, sessionView } from "./test-fixtures.js";

/** A project whose `.harness/` is broken in the ways `recovery` lists. */
function brokenView(recovery: RecoveryView): SessionView {
  return { ...sessionView(null), recovery };
}

const STOPPED_REVIEW: RecoveryView = {
  problems: [
    {
      file: "chunks/001/review.json",
      message: "is missing: LarkCode stopped while it reviewed your edits",
      repair: "back-to-decision",
    },
  ],
  restorePoint: null,
};

const BROKEN_PLAN: RecoveryView = {
  problems: [{ file: "plan.json", message: "Unexpected end of JSON input", repair: "restore" }],
  restorePoint: { label: "chunk-001", date: "2026-12-15T14:08:00.000Z" },
};

async function openBroken(view: SessionView, overrides: Partial<MethodHandlers> = {}) {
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

describe("the recovery screen", () => {
  it("lists what is broken and repairs it into the workspace", async () => {
    const repaired = sessionView(harnessView({ phase: "AWAIT_DECISION" }));
    const recover = vi.fn(async () => result(repaired, ["Repaired chunks/001/review.json."]));
    await openBroken(brokenView(STOPPED_REVIEW), { "session.recover": recover });

    expect(await screen.findByText(".harness/chunks/001/review.json")).toBeTruthy();
    expect(screen.getByText(/LarkCode stopped while it reviewed your edits/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Restore from checkpoint/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Repair" }));

    await waitFor(() => expect(recover).toHaveBeenCalledWith({ method: "repair" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Repair" })).toBeNull());
  });

  it("offers a restore, without a repair, when a file the session needs is broken", async () => {
    const recover = vi.fn(async () => result(sessionView(harnessView())));
    await openBroken(brokenView(BROKEN_PLAN), { "session.recover": recover });

    fireEvent.click(await screen.findByRole("button", { name: "Restore from checkpoint chunk-001" }));

    expect(screen.queryByRole("button", { name: "Repair" })).toBeNull();
    await waitFor(() => expect(recover).toHaveBeenCalledWith({ method: "restore" }));
  });

  it("starts fresh only after the user confirms", async () => {
    const recover = vi.fn(async () => result(sessionView(null), ["Removed LarkCode's files."]));
    await openBroken(brokenView(BROKEN_PLAN), { "session.recover": recover });

    fireEvent.click(await screen.findByRole("button", { name: "Start fresh…" }));
    expect(recover).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));

    await waitFor(() => expect(recover).toHaveBeenCalledWith({ method: "reset" }));
    expect(await screen.findByText(/isn't set up in this folder yet/)).toBeTruthy();
  });

  it("keeps the files when the user backs out of starting fresh", async () => {
    const recover = vi.fn(async () => result(sessionView(null)));
    await openBroken(brokenView(BROKEN_PLAN), { "session.recover": recover });

    fireEvent.click(await screen.findByRole("button", { name: "Start fresh…" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep the files" }));

    expect(screen.queryByRole("button", { name: "Start fresh" })).toBeNull();
    expect(recover).not.toHaveBeenCalled();
  });
});
