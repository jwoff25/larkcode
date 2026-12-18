import { PhaseSchema } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { canRun, guideFor } from "./phase-actions.js";

describe("guideFor", () => {
  it("offers approve, reject with a reason, and back while a chunk waits for a decision", () => {
    expect(guideFor("AWAIT_DECISION").actions).toEqual([
      { id: "approve", label: "Approve" },
      { id: "reject", label: "Reject…", asksReason: true },
      { id: "reexplain", label: "Re-explain" },
      { id: "back", label: "Back" },
    ]);
  });

  it("offers Next chunk instead of Approve for a chunk the user approved and went back to", () => {
    expect(guideFor("AWAIT_DECISION", "approved").actions.map((a) => a.label)).toEqual([
      "Next chunk",
      "Reject…",
      "Re-explain",
      "Back",
    ]);
    expect(canRun("AWAIT_DECISION", "approve", "approved")).toBe(true);
    expect(guideFor("QUIZ", "approved").title).toBe("Quiz");
  });

  it("offers the quiz, skipping it, re-explaining, rejecting and going back at the quiz, but not approving", () => {
    expect(guideFor("QUIZ").actions.map((a) => a.id)).toEqual(["startQuiz", "skipQuiz", "reexplain", "reject", "back"]);
    expect(canRun("QUIZ", "approve")).toBe(false);
    expect(canRun("QUIZ", "reexplain")).toBe(true);
  });

  it("offers manual tests, approving, skipping them, re-explaining, rejecting and going back at VERIFY", () => {
    expect(guideFor("VERIFY").actions.map((a) => a.id)).toEqual([
      "startManualTests",
      "approve",
      "skipManualTests",
      "reexplain",
      "reject",
      "back",
    ]);
    expect(canRun("VERIFY", "approve")).toBe(true);
  });

  it("turns down a re-plan without asking for a reason", () => {
    expect(guideFor("REPLAN_REVIEW").actions.map((a) => a.label)).toEqual([
      "Take the new LLD",
      "Keep the old LLD",
      "Back",
    ]);
    expect(guideFor("REPLAN_REVIEW").actions[1]).toMatchObject({ id: "reject", asksReason: false });
  });

  it("has a title and hint for every phase", () => {
    for (const phase of PhaseSchema.options) {
      const guide = guideFor(phase);
      expect(guide.title.length).toBeGreaterThan(0);
      expect(guide.hint.length).toBeGreaterThan(0);
    }
  });

  it("says which phases allow an action", () => {
    expect(canRun("PLAN_REVIEW", "approve")).toBe(true);
    expect(canRun("SPEC", "approve")).toBe(false);
    expect(canRun("ALTERNATIVE", "next")).toBe(true);
    expect(canRun("DONE", "reject")).toBe(false);
  });
});
