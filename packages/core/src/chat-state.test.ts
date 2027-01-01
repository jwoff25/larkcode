import { type Config, defaultConfig, type Phase, type Plan } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import {
  checkSessionAction,
  renderSessionActions,
  renderSessionFacts,
  type SessionAction,
  type SessionFacts,
  sessionFacts,
} from "./chat-state.js";
import { PhaseError, phaseSummary, uiNextStepHint, withoutCliGuidance } from "./phases.js";

const PLAN: Plan = {
  chunks: [
    { id: "001", title: "Add the store", intent: "x", files: ["a"], dependsOn: [], status: "approved" },
    { id: "002", title: "Add the view", intent: "x", files: ["b"], dependsOn: ["001"], status: "pending" },
  ],
} as unknown as Plan;
const SPEC = "# Multi-project support\n\n_High Level Design (HLD)_\n";

const facts = (
  phase: Phase,
  { config = defaultConfig("learn"), pending = [] as string[], chunkId = null as string | null } = {},
): SessionFacts => sessionFacts({ phase, chunkId, approvedSha: null, attempt: 0 }, config, PLAN, SPEC, pending);

const allowed = (f: SessionFacts): SessionAction[] =>
  (
    [
      "approve",
      "reject",
      "back",
      "go-to-chunk",
      "restart-plan",
      "restart-spec",
      "start-fresh",
      "draft-hld",
      "write-lld",
      "next-chunk",
      "take-quiz",
      "skip-quiz",
      "manual-tests",
      "skip-manual-tests",
      "reexplain",
      "update-lld",
    ] as const
  ).filter((action) => checkSessionAction(action, f) === null);

describe("session facts", () => {
  it("says the HLD exists and is approved once it is, and that the LLD isn't written yet", () => {
    const f = facts("ANSWER_KEY");
    expect(f.hld).toEqual({ status: "approved", title: "Multi-project support" });
    expect(f.lld).toEqual({ status: "none", chunkCount: 0 });
    const text = renderSessionFacts(f);
    expect(text).toContain('High Level Design (HLD): written "Multi-project support" and approved');
    expect(text).toContain("Low Level Design (LLD): none written yet.");
    expect(text).toContain("They are always right");
    expect(text).not.toMatch(/larkcode [a-z]/);
  });

  it("says a small change has no HLD or LLD, and that starting over does it again in one chunk", () => {
    const [chunk] = PLAN.chunks;
    if (!chunk) throw new Error("PLAN has no chunk");
    const small: Plan = { chunks: [{ ...chunk, wholeRequest: true }] };
    const cursor = { phase: "GENERATE_CHUNK", chunkId: "001", approvedSha: null, attempt: 0 } as const;
    const f = sessionFacts(cursor, defaultConfig("learn"), small, SPEC, []);
    expect(f.isSmallChange).toBe(true);
    expect(facts("GENERATE_CHUNK", { chunkId: "001" }).isSmallChange).toBe(false);
    expect(renderSessionFacts(f)).toContain("it has no HLD and no LLD");
    expect(renderSessionFacts(f)).not.toContain("(HLD): written");
    expect(renderSessionActions(f)).toContain("- restart-plan: do the small change again from the start, still in one");
  });

  it("lists the requests waiting for a plan", () => {
    const text = renderSessionFacts(facts("SPEC", { pending: ["Attach images", "Terminal tabs"] }));
    expect(text).toContain("HLD): none written yet.");
    expect(text).toContain("1. Attach images\n  2. Terminal tabs");
  });

  it("names the chunk on show", () => {
    const f = facts("VERIFY", { chunkId: "002" });
    expect(f.currentChunk).toEqual({ id: "002", title: "Add the view", position: 2, intent: "x", files: ["b"] });
    expect(renderSessionFacts(f)).toContain(`Current chunk: 002 "Add the view" (2 of 2), in the user's files`);
    expect(renderSessionFacts(f)).toContain("Chunks approved: 1 of 2.");
  });
});

describe("checkSessionAction", () => {
  it("never allows manual tests or a quiz before the LLD exists", () => {
    for (const phase of ["SPEC", "SPEC_REVIEW", "ANSWER_KEY", "PLAN", "PLAN_REVIEW"] as const) {
      const f = facts(phase, { config: { ...defaultConfig("learn"), manualTests: { mode: "optional" } } as Config });
      expect(checkSessionAction("manual-tests", f)).toMatch(/^I can't write manual tests right now: /);
      expect(checkSessionAction("take-quiz", f)).not.toBeNull();
    }
    expect(checkSessionAction("manual-tests", facts("ANSWER_KEY"))).toContain("manual tests are off");
  });

  it("goes back to the HLD from any phase after it was approved, and writes the LLD only before one exists", () => {
    expect(allowed(facts("ANSWER_KEY"))).toEqual(["back", "restart-spec", "start-fresh", "write-lld"]);
    expect(checkSessionAction("restart-spec", facts("SPEC_REVIEW"))).toContain("already under review");
    expect(checkSessionAction("write-lld", facts("SPEC_REVIEW"))).toContain("has to be approved");
    expect(checkSessionAction("write-lld", facts("PLAN_REVIEW"))).toContain("already written");
    expect(checkSessionAction("restart-spec", facts("AWAIT_DECISION", { chunkId: "002" }))).toBeNull();
  });

  it("drafts an HLD only when idle with a request waiting", () => {
    expect(checkSessionAction("draft-hld", facts("SPEC", { pending: ["x"] }))).toBeNull();
    expect(checkSessionAction("draft-hld", facts("SPEC"))).toContain("no request waiting");
    expect(checkSessionAction("draft-hld", facts("PLAN_REVIEW", { pending: ["x"] }))).toContain("a task is under way");
  });

  it("follows the quiz and manual test settings", () => {
    const gated = { ...defaultConfig("learn"), quiz: { mode: "gated", passThreshold: 0.8 } } as Config;
    const quiz = facts("QUIZ", { config: gated, chunkId: "002" });
    expect(checkSessionAction("skip-quiz", quiz)).toContain("requires the quiz");
    expect(checkSessionAction("approve", quiz)).toContain("requires the quiz");
    expect(checkSessionAction("take-quiz", quiz)).toBeNull();
    const verify = { ...defaultConfig("learn"), manualTests: { mode: "optional" } } as Config;
    expect(checkSessionAction("manual-tests", facts("QUIZ", { config: verify, chunkId: "002" }))).toContain(
      "after the quiz",
    );
    expect(allowed(facts("VERIFY", { config: verify, chunkId: "002" }))).toEqual(
      expect.arrayContaining(["manual-tests", "skip-manual-tests", "approve", "reject", "back"]),
    );
  });

  it("lists what is and isn't possible for the planner", () => {
    const text = renderSessionActions(facts("ANSWER_KEY"));
    expect(text).toContain("- write-lld: write the Low Level Design");
    expect(text).toContain("- manual-tests: manual tests are off in Settings.");
  });
});

describe("guidance for the app", () => {
  it("drops CLI commands and flags from core's messages, keeping the rest", () => {
    expect(withoutCliGuidance('Can\'t go back now: the session is at ANSWER_KEY. Run "larkcode lld".')).toBe(
      "Can't go back now: the session is at ANSWER_KEY.",
    );
    expect(withoutCliGuidance("The plan is already written. Pass --feedback to change it, or approve it.")).toBe(
      "The plan is already written.",
    );
    expect(withoutCliGuidance("To go back, run:\n\n```\nlarkcode restart spec\n```\n\nThat keeps a checkpoint.")).toBe(
      "That keeps a checkpoint.",
    );
    expect(
      withoutCliGuidance('Chunk 001 has a quiz to pass before you can approve it: run "larkcode quiz". Or skip it.'),
    ).toBe("Chunk 001 has a quiz to pass before you can approve it. Or skip it.");
    // The app's name, and commands that aren't LarkCode's, stay.
    expect(withoutCliGuidance("LarkCode writes the LLD next. Run `npm test` to check.")).toBe(
      "LarkCode writes the LLD next. Run `npm test` to check.",
    );
  });

  it("says a wrong-phase step in the app's words, and in CLI commands for the CLI", () => {
    const err = new PhaseError("ANSWER_KEY", "go back");
    expect(err.message).toContain('Run "larkcode lld".');
    expect(err.uiMessage).toBe(`Can't go back now: ${phaseSummary("ANSWER_KEY")} ${uiNextStepHint("ANSWER_KEY")}`);
    expect(err.uiMessage).not.toMatch(/larkcode [a-z]/);
    expect(uiNextStepHint("ANSWER_KEY")).toContain("go back to the HLD");
  });
});
