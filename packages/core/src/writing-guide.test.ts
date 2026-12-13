import { describe, expect, it } from "vitest";
import { WRITING_PRINCIPLES, type WritingKind, writingGuide } from "./writing-guide.js";

const KINDS: WritingKind[] = [
  "spec",
  "questions",
  "plan",
  "explanation",
  "chat",
  "quiz",
  "review",
  "manual-tests",
  "code",
];

describe("writingGuide", () => {
  it("covers the handbook's five criteria", () => {
    for (const criterion of ["Accurate", "Clear", "Concise", "Coherent", "Appropriate"]) {
      expect(WRITING_PRINCIPLES).toContain(`- ${criterion}.`);
    }
  });

  it("gives every kind the shared principles followed by rules of its own", () => {
    const rules = KINDS.map((kind) => {
      const guide = writingGuide(kind);
      expect(guide.startsWith(`${WRITING_PRINCIPLES}\n\n`)).toBe(true);
      return guide.slice(WRITING_PRINCIPLES.length).trim();
    });
    expect(new Set(rules).size).toBe(KINDS.length);
    expect(rules.every((r) => r.length > 0)).toBe(true);
  });
});
