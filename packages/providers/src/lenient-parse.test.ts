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

  it("names the unknown key too when a field is missing, since it may be that field misspelled", () => {
    const { error } = parseLeniently(Schema, { summry: "Fine.", problems: [] });

    expect(error?.issues.map((issue) => issue.code).sort()).toEqual(["invalid_type", "unrecognized_keys"]);
  });
});
