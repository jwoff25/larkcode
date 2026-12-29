import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseLeniently } from "./lenient-parse.js";

const Schema = z.strictObject({
  summary: z.string(),
  problems: z.array(z.strictObject({ where: z.string(), fix: z.string().optional() })),
});

describe("parseLeniently", () => {
  it("drops keys the schema doesn't know, at any depth, and leaves the value it was given alone", () => {
    const value = { summary: "Fine.", mood: "calm", problems: [{ where: "a" }, { where: "b", note: "x", rank: 1 }] };
    const before = structuredClone(value);

    expect(parseLeniently(Schema, value).data).toEqual({
      summary: "Fine.",
      problems: [{ where: "a" }, { where: "b" }],
    });
    expect(value).toEqual(before);
  });

  it("cuts a remark over its limit at a word, but never code, a path or a short field", () => {
    const Limited = z.strictObject({
      note: z.string().max(100).optional(),
      path: z.string().max(255).optional(),
      html: z.string().max(12_000).optional(),
      name: z.string().max(40).optional(),
    });

    const { data } = parseLeniently(Limited, { note: "seven letters ".repeat(20) });

    expect(data?.note).toMatch(/ (?:seven|letters)…$/);
    expect(data?.note?.length).toBeLessThanOrEqual(100);
    expect(parseLeniently(Limited, { path: "a/".repeat(200) }).success).toBe(false);
    expect(parseLeniently(Limited, { html: "<p> </p>".repeat(2_000) }).success).toBe(false);
    expect(parseLeniently(Limited, { name: "a long name ".repeat(9) }).success).toBe(false);
  });

  it("names the unknown key too when a field is missing, since it may be that field misspelled", () => {
    const { error } = parseLeniently(Schema, { summry: "Fine.", problems: [] });

    expect(error?.issues.map((issue) => issue.code).sort()).toEqual(["invalid_type", "unrecognized_keys"]);
  });
});
