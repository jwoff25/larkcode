import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { splitByTokens, summarize } from "./compaction.js";
import { type RolePrompt, runRole } from "./roles.js";

const prompt: RolePrompt<{ spec: string; lld: string }, { ok: boolean }> = {
  role: "chunker",
  name: "test",
  system: "Do it.",
  schema: z.object({ ok: z.boolean() }),
  render: ({ spec, lld }) => [{ role: "user", content: `HLD:\n${spec}\nLLD:\n${lld}` }],
};
/** With `LONG_SPEC`, more than a 16k window has room for, though either fits alone. */
const LONG_LLD = "file ".repeat(2_800);
const LONG_SPEC = "word ".repeat(6_400);
const summaryReply = (summary: string) => JSON.stringify({ summary });
const lastPrompt = (requests: readonly { messages: readonly { content: string }[] }[]) =>
  requests.at(-1)?.messages[0]?.content ?? "";

describe("runRole with a design too long for the context window", () => {
  it("summarizes the longest design with the role's own model, then sends the request", async () => {
    const { provider, requests } = scriptedProvider([summaryReply("- Uses SQLite"), '{"ok":true}'], {
      maxContext: 16_000,
    });

    const { value } = await runRole(provider, prompt, { spec: `one ${LONG_SPEC}`, lld: LONG_LLD });

    expect(value).toEqual({ ok: true });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.system).toContain("You shorten text for LarkCode");
    expect(lastPrompt(requests)).toMatch(
      /^HLD:\n\(Summarized from the full High Level Design.*\n\n- Uses SQLite\nLLD:\nfile /,
    );
  });

  it("reuses the summary for the next request with the same design", async () => {
    const input = { spec: `two ${LONG_SPEC}`, lld: LONG_LLD };
    const { provider, requests } = scriptedProvider([summaryReply("Short."), '{"ok":true}', '{"ok":true}'], {
      maxContext: 16_000,
    });

    await runRole(provider, prompt, input);
    await runRole(provider, prompt, input);

    expect(requests).toHaveLength(3);
    expect(lastPrompt(requests)).toContain("Short.");
  });

  it("sends the design in full when the model can't summarize it", async () => {
    const spec = `three ${LONG_SPEC}`;
    const { provider, requests } = scriptedProvider([...Array<string>(6).fill("no"), '{"ok":true}'], {
      maxContext: 16_000,
    });

    await runRole(provider, prompt, { spec, lld: LONG_LLD });

    expect(lastPrompt(requests)).toContain(spec);
  });

  it("changes nothing when the prompt fits", async () => {
    const { provider, requests } = scriptedProvider(['{"ok":true}']);

    await runRole(provider, prompt, { spec: `four ${LONG_SPEC}`, lld: LONG_LLD });

    expect(requests).toHaveLength(1);
  });
});

describe("summarize", () => {
  it("summarizes a text longer than the window part by part, and cuts a summary that is too long", async () => {
    const { provider, requests } = scriptedProvider([summaryReply("First."), summaryReply("x".repeat(9_000))], {
      maxContext: 8_000,
    });
    const text = `${"line\n".repeat(4_000)}`;

    const summary = await summarize({ provider, role: "planner", what: "a chat", text, maxTokens: 500 });

    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages[0]?.content).toContain("Summarize part 2 of 2 of a chat");
    expect(summary).toMatch(/^First\.\n\nx+\n\[\.\.\. cut to fit/);
  });
});

describe("splitByTokens", () => {
  it("cuts between lines, and inside a line only when it is too long on its own", () => {
    expect(splitByTokens("aaaa\nbbbb\n", 100)).toEqual(["aaaa\nbbbb\n"]);
    expect(splitByTokens("aaaa\nbbbb\n", 2)).toEqual(["aaaa\n", "bbbb\n"]);
    const parts = splitByTokens("a".repeat(100), 10);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe("a".repeat(100));
  });
});
