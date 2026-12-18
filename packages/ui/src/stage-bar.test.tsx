import type { HarnessView } from "@larkcode/rpc";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { stagesFor } from "./stage-bar.js";
import { fakeSession, harnessView, planChunk, sessionView } from "./test-fixtures.js";

function states(overrides: Partial<HarnessView>): string[] {
  return stagesFor(harnessView(overrides)).map((stage) => `${stage.label}:${stage.state}`);
}

function activeTab(): string | undefined {
  return document.querySelector(".dv-tab.dv-active-tab")?.textContent ?? undefined;
}

describe("stagesFor", () => {
  it("marks the steps done, current and still to come as the session moves on", () => {
    const none = { plan: { chunks: [] }, chunkId: null, presented: null };
    expect(states({ ...none, phase: "SPEC", request: null })).toEqual([
      "Request:current",
      "HLD:todo",
      "LLD:todo",
      "Done:todo",
    ]);
    expect(states({ ...none, phase: "SPEC_REVIEW" })).toEqual(["Request:done", "HLD:current", "LLD:todo", "Done:todo"]);
    expect(states({ ...none, phase: "PLAN_REVIEW" })).toEqual(["Request:done", "HLD:done", "LLD:current", "Done:todo"]);
    expect(
      states({
        phase: "AWAIT_DECISION",
        chunkId: "002",
        plan: { chunks: [planChunk("001", "approved"), planChunk("002", "presented"), planChunk("003")] },
      }),
    ).toEqual(["Request:done", "HLD:done", "LLD:done", "1:done", "2:current", "3:todo", "Done:todo"]);
    expect(
      states({ phase: "DONE", chunkId: "001", plan: { chunks: [planChunk("001", "approved")] } }).slice(-2),
    ).toEqual(["1:done", "Done:current"]);
  });

  it("leaves out chunks a re-plan replaced", () => {
    const plan = { chunks: [planChunk("001", "superseded"), planChunk("002", "presented")] };
    const chunks = stagesFor(harnessView({ chunkId: "002", plan })).filter((stage) => stage.isChunk);
    expect(chunks.map((stage) => stage.label)).toEqual(["1"]);
    expect(chunks[0]?.title).toBe("Chunk 1 of 1: Chunk 002 title");
  });
});

describe("the stage bar", () => {
  it("shows where the session is, and opens the panel that shows each step", async () => {
    const view = sessionView(harnessView());
    const session = fakeSession({ "app.chooseProject": vi.fn(async () => view) });
    render(<App client={session.client} />);
    fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
    const bar = await screen.findByRole("navigation", { name: "Progress" });
    await waitFor(() => expect(activeTab()).toBe("This chunk"));

    const current = within(bar).getByRole("button", { name: "Chunk 1 of 2" });
    expect(current.getAttribute("aria-current")).toBe("step");

    // Clicked again until the dock is ready for it: it finishes setting up a moment after its first tabs show.
    await waitFor(() => {
      fireEvent.click(within(bar).getByRole("button", { name: "HLD" }));
      expect(activeTab()).toBe("Plan");
    });
    expect(screen.getByRole("region", { name: "HLD" })).toBeTruthy();

    fireEvent.click(within(bar).getByRole("button", { name: "LLD" }));
    expect(await screen.findByRole("region", { name: "LLD" })).toBeTruthy();

    fireEvent.click(current);
    await waitFor(() => expect(activeTab()).toBe("This chunk"));

    fireEvent.click(within(bar).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(activeTab()).toBe("History"));
  });
});
