import { describe, expect, it, vi } from "vitest";
import { createReadyNotifier, type Notice, type ReadyStep, readyNotice } from "./ready-notice.js";

const CHUNK: ReadyStep = { kind: "chunk", title: "Add the parser", position: 2, total: 5 };
const QUIZ: ReadyStep = { kind: "quiz", chunkTitle: "Add the parser" };

describe("readyNotice", () => {
  it.each<[ReadyStep, Notice]>([
    [
      { kind: "hld", title: "Word counter" },
      { title: "HLD ready in demo", body: "Word counter is ready to review." },
    ],
    [
      { kind: "lld", chunkCount: 5 },
      { title: "LLD ready in demo", body: "The plan of 5 chunks is ready to review." },
    ],
    [
      { kind: "lld", chunkCount: 1 },
      { title: "LLD ready in demo", body: "The plan of 1 chunk is ready to review." },
    ],
    [
      { kind: "lld-changes" },
      { title: "LLD changes ready in demo", body: "The proposed changes to the rest of the plan are ready to review." },
    ],
    [CHUNK, { title: "Chunk ready in demo", body: "Add the parser (2 of 5) is ready to review." }],
    [QUIZ, { title: "Quiz ready in demo", body: "The questions on Add the parser are ready." }],
    [
      { kind: "manual-tests", chunkTitle: "Add the parser", count: 3 },
      { title: "Manual tests ready in demo", body: "Add the parser has 3 manual tests to try." },
    ],
    [
      { kind: "manual-tests", chunkTitle: "Add the parser", count: 1 },
      { title: "Manual tests ready in demo", body: "Add the parser has 1 manual test to try." },
    ],
    [
      { kind: "manual-tests", chunkTitle: "Add the parser", count: 0 },
      { title: "Manual tests ready in demo", body: "Add the parser has nothing to test by hand yet." },
    ],
  ])("names the project and what is ready for %o", (step, notice) => {
    expect(readyNotice(step, "demo")).toEqual(notice);
  });
});

describe("createReadyNotifier", () => {
  function notifier(isFocused: boolean) {
    const dismissed: string[] = [];
    const shown: { notice: Notice; click: () => void }[] = [];
    const focusWindow = vi.fn();
    const ready = createReadyNotifier({
      isAppFocused: () => isFocused,
      focusWindow,
      show: (notice, click) => {
        shown.push({ notice, click });
        return () => dismissed.push(notice.title);
      },
    });
    return { ready, shown, dismissed, focusWindow };
  }

  it("shows nothing while the user is in the app", () => {
    const { ready, shown } = notifier(true);
    ready.notify(CHUNK, "demo");
    expect(shown).toEqual([]);
  });

  it("notifies while the user is in another app, and a click brings the window to the front", () => {
    const { ready, shown, focusWindow } = notifier(false);
    ready.notify(CHUNK, "demo");
    expect(shown.map((s) => s.notice.title)).toEqual(["Chunk ready in demo"]);
    expect(focusWindow).not.toHaveBeenCalled();
    shown[0]?.click();
    expect(focusWindow).toHaveBeenCalledOnce();
  });

  it("replaces the last notification with a newer one, and takes it away when the user is back", () => {
    const { ready, dismissed } = notifier(false);
    ready.notify(CHUNK, "demo");
    ready.notify(QUIZ, "demo");
    expect(dismissed).toEqual(["Chunk ready in demo"]);
    ready.clear();
    ready.clear();
    expect(dismissed).toEqual(["Chunk ready in demo", "Quiz ready in demo"]);
  });
});
