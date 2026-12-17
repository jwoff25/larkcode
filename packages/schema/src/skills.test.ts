import { describe, expect, it } from "vitest";
import { ActiveSkillsSchema, MAX_ACTIVE_SKILLS, SkillFrontMatterSchema, SkillNameSchema } from "./skills.js";

describe("SkillNameSchema", () => {
  it("accepts lowercase names with single hyphens", () => {
    for (const name of ["pdf", "pdf-processing", "a1-b2-c3", "x".repeat(64)]) {
      expect(SkillNameSchema.safeParse(name).success).toBe(true);
    }
  });

  it("refuses capitals, edge or double hyphens, other characters, an empty name and one too long", () => {
    for (const name of ["PDF", "-pdf", "pdf-", "pdf--forms", "pdf_forms", "pdf forms", "", "x".repeat(65)]) {
      expect(SkillNameSchema.safeParse(name).success).toBe(false);
    }
  });
});

describe("SkillFrontMatterSchema", () => {
  it("keeps the format's other fields and trims the description", () => {
    expect(SkillFrontMatterSchema.parse({ name: "lint", description: " Lints. ", license: "MIT" })).toEqual({
      name: "lint",
      description: "Lints.",
      license: "MIT",
    });
  });

  it("refuses a missing, blank or too long description", () => {
    expect(SkillFrontMatterSchema.safeParse({ name: "lint" }).success).toBe(false);
    expect(SkillFrontMatterSchema.safeParse({ name: "lint", description: "  " }).success).toBe(false);
    expect(SkillFrontMatterSchema.safeParse({ name: "lint", description: "d".repeat(1025) }).success).toBe(false);
  });
});

describe("ActiveSkillsSchema", () => {
  it(`holds up to ${MAX_ACTIVE_SKILLS} valid names`, () => {
    const names = Array.from({ length: MAX_ACTIVE_SKILLS }, (_, i) => `skill-${i}`);

    expect(ActiveSkillsSchema.parse({ active: names })).toEqual({ active: names });
    expect(ActiveSkillsSchema.safeParse({ active: [...names, "one-more"] }).success).toBe(false);
    expect(ActiveSkillsSchema.safeParse({ active: ["Bad Name"] }).success).toBe(false);
    expect(ActiveSkillsSchema.safeParse({ active: [], extra: 1 }).success).toBe(false);
  });
});
