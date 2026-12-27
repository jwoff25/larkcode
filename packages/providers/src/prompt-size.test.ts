import { describe, expect, it } from "vitest";
import { z } from "zod";
import { estimateMessageTokens, estimateRequestTokens, estimateSchemaTokens, estimateTokens } from "./prompt-size.js";

describe("estimateTokens", () => {
  it("counts ASCII text at about 3.6 characters a token, and anything else at one each", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("a".repeat(360))).toBe(100);
    expect(estimateTokens("你好世界")).toBe(4);
    expect(estimateTokens(`${"a".repeat(36)}你好`)).toBe(12);
  });
});

describe("estimateRequestTokens", () => {
  it("adds the system prompt, every message and the images", () => {
    const image = { mediaType: "image/png", data: "AAAA" };
    const messages = [{ role: "user" as const, content: "a".repeat(36), images: [image] }];

    expect(estimateMessageTokens(messages)).toBe(1610);
    expect(estimateRequestTokens({ system: "a".repeat(36), messages })).toBe(1620);
  });
});

describe("estimateSchemaTokens", () => {
  it("grows with the schema", () => {
    const small = estimateSchemaTokens(z.object({ a: z.string() }));
    expect(small).toBeGreaterThan(20);
    expect(estimateSchemaTokens(z.object({ a: z.string(), b: z.array(z.string()) }))).toBeGreaterThan(small);
  });
});
