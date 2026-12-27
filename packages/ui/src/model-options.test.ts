import { describe, expect, it } from "vitest";
import { formatContextWindow, matchingModels } from "./model-options.js";

const model = (id: string, name = id) => ({ id, name, contextWindow: null });
const MODELS = [model("gpt-5.5-mini"), model("gpt-5.5"), model("claude-sonnet-5-5", "Claude Sonnet 5.5")];
const ids = (query: string) => matchingModels(MODELS, query).map((m) => m.id);

describe("matchingModels", () => {
  it("matches every word, in the id or the name, in any case", () => {
    expect(ids("")).toEqual(["gpt-5.5-mini", "gpt-5.5", "claude-sonnet-5-5"]);
    expect(ids("mini GPT")).toEqual(["gpt-5.5-mini"]);
    expect(ids("sonnet 5.5")).toEqual(["claude-sonnet-5-5"]);
    expect(ids("llama")).toEqual([]);
  });

  it("puts an exact id first", () => {
    expect(ids("gpt-5.5")).toEqual(["gpt-5.5", "gpt-5.5-mini"]);
  });
});

describe("formatContextWindow", () => {
  it("shortens the number", () => {
    expect([512, 8192, 200_000, 1_000_000, 1_048_576].map(formatContextWindow)).toEqual([
      "512",
      "8k",
      "200k",
      "1M",
      "1.05M",
    ]);
  });
});
