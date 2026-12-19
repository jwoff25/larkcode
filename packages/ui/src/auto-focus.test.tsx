import type { HarnessView, SessionView } from "@larkcode/rpc";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { focusMomentFor } from "./dock-layout.js";
import { fakeSession, harnessView, result, sessionView } from "./test-fixtures.js";

afterEach(() => localStorage.clear());

const minimal = { layout: { preset: "minimal" } } as const;
const atSpec = { phase: "SPEC", presented: null, quiz: null, chunkId: null, ...minimal } as const;

function activeTab(): string | undefined {
  return document.querySelector(".dv-tab.dv-active-tab")?.textContent ?? undefined;
}

function openTab(title: string): void {
  const tab = [...document.querySelectorAll<HTMLElement>(".dv-tab")].find((el) => el.textContent === title);
  if (!tab) throw new Error(`no ${title} tab`);
  fireEvent.pointerDown(tab);
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

/** Opens the app on `first`; each chat message then answers with the next view in `then`. */
async function openApp(first: SessionView, then: SessionView[]) {
  const chat = vi.fn();
  for (const view of then) chat.mockImplementationOnce(async () => result(view));
  const session = fakeSession({ "app.chooseProject": vi.fn(async () => first), "session.chat": chat });
  render(<App client={session.client} />);
  fireEvent.click(screen.getByRole("button", { name: "Open a project folder…" }));
  await screen.findByRole("region", { name: "Chat" });
  await waitFor(() => expect(document.querySelectorAll(".dv-tab").length).toBeGreaterThan(0));
  return chat;
}

async function send(chat: ReturnType<typeof vi.fn>, calls: number) {
  fireEvent.change(screen.getByRole("textbox", { name: "Message LarkCode" }), { target: { value: "go" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(chat).toHaveBeenCalledTimes(calls));
}

describe("bringing the ready panel to the front", () => {
  it("opens Plan on the HLD when the spec is ready, and Changes when a chunk is ready", async () => {
    const chat = await openApp(sessionView(harnessView(atSpec)), [
      sessionView(harnessView({ ...atSpec, phase: "SPEC_REVIEW" })),
      sessionView(harnessView({ ...atSpec, phase: "SPEC_REVIEW", spec: "# Spec\n\nRevised." })),
      sessionView(harnessView(minimal)),
    ]);
    openTab("Code");
    await waitFor(() => expect(activeTab()).toBe("Code"));

    await send(chat, 1);
    await waitFor(() => expect(activeTab()).toBe("Plan"));
    expect(screen.getByRole("region", { name: "HLD" })).toBeTruthy();

    // A revised spec is new too, so it comes back to the front.
    openTab("Code");
    await waitFor(() => expect(activeTab()).toBe("Code"));
    await send(chat, 2);
    await waitFor(() => expect(activeTab()).toBe("Plan"));

    await send(chat, 3);
    await waitFor(() => expect(activeTab()).toBe("Changes"));
  });

  it("shows a new chunk's changes first, and Manual tests only once its test cases are written", async () => {
    const tests = { mode: "gated" as const, note: null, prerequisites: [], tests: [], testData: [] };
    const chat = await openApp(
      sessionView(harnessView({ ...minimal, phase: "VERIFY", manualTests: { ...tests, isWritten: false } })),
      [sessionView(harnessView({ ...minimal, phase: "VERIFY", manualTests: { ...tests, isWritten: true } }))],
    );
    await waitFor(() => expect(activeTab()).toBe("Changes"));

    await send(chat, 1);
    await waitFor(() => expect(activeTab()).toBe("Manual tests"));
  });

  it("leaves the user's tab alone when nothing new is ready", async () => {
    const view = sessionView(harnessView(minimal));
    const chat = await openApp(view, [view]);
    await waitFor(() => expect(activeTab()).toBe("Changes"));
    openTab("Code");
    await waitFor(() => expect(activeTab()).toBe("Code"));

    await send(chat, 1);
    expect(activeTab()).toBe("Code");
  });
});

describe("focusMomentFor", () => {
  const at = (overrides: Partial<HarnessView>) => focusMomentFor(harnessView(overrides));

  it("names the panel for each kind of thing that becomes ready", () => {
    expect(at({ phase: "SPEC_REVIEW" })?.panel).toBe("plan");
    expect(at({ phase: "PLAN_REVIEW" })?.panel).toBe("plan");
    expect(at({ phase: "REPLAN_REVIEW" })?.panel).toBe("plan");
    expect(at({ phase: "AWAIT_DECISION" })?.panel).toBe("changes");
    const round = { graded: false as const, reexplanation: null, questions: [] };
    expect(at({ phase: "QUIZ", quiz: { mode: "gated", passThreshold: 0.8, rounds: [round] } })?.panel).toBe("quiz");
    const written = { mode: "gated" as const, note: null, prerequisites: [], tests: [], isWritten: true, testData: [] };
    expect(at({ phase: "VERIFY", manualTests: written })?.panel).toBe("tests");
    expect(at({ phase: "RECONCILE" })?.panel).toBe("review");
  });

  it("keeps a new chunk's changes in front until its quiz questions or manual tests are written", () => {
    // Just arrived: the quiz and the manual tests are still a button to press.
    expect(at({ phase: "QUIZ", quiz: { mode: "gated", passThreshold: 0.8, rounds: [] } })?.panel).toBe("changes");
    const unwritten = {
      mode: "gated" as const,
      note: null,
      prerequisites: [],
      tests: [],
      isWritten: false,
      testData: [],
    };
    expect(at({ phase: "VERIFY", manualTests: unwritten })?.panel).toBe("changes");
  });

  it("switches nothing while LarkCode is still working", () => {
    for (const phase of ["INIT", "SPEC", "ANSWER_KEY", "PLAN", "GENERATE_CHUNK", "REPLAN", "CHECKPOINT"] as const) {
      expect(at({ phase })).toBeUndefined();
    }
  });

  it("changes its key when something new is ready for the same panel", () => {
    expect(at({ phase: "AWAIT_DECISION", chunkId: "001" })?.key).not.toBe(
      at({ phase: "AWAIT_DECISION", chunkId: "002" })?.key,
    );
    expect(at({ phase: "SPEC_REVIEW", spec: "a" })?.key).not.toBe(at({ phase: "SPEC_REVIEW", spec: "b" })?.key);
    expect(
      at({
        phase: "VERIFY",
        manualTests: { mode: "gated", note: null, prerequisites: [], tests: [], isWritten: false, testData: [] },
      })?.key,
    ).not.toBe(
      at({
        phase: "VERIFY",
        manualTests: { mode: "gated", note: null, prerequisites: [], tests: [], isWritten: true, testData: [] },
      })?.key,
    );
    expect(at({ phase: "AWAIT_DECISION" })?.key).toBe(at({ phase: "AWAIT_DECISION" })?.key);
  });
});
