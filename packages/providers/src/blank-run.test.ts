import type { ModelRef } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BlankRun, closeJson, MAX_BLANK_RUN } from "./blank-run.js";
import { createProvider } from "./factory.js";
import { generateObject } from "./structured.js";
import type { TextRequest } from "./types.js";

const ref: ModelRef = { provider: "alibaba-token-plan", model: "deepseek-v4.1-flash" };
const env = { ALIBABA_TOKEN_PLAN_API_KEY: "k" };
const BLANKS = "  \n\n".repeat(25);

const event = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({
    ...{ id: "c", object: "chat.completion.chunk", created: 0, model: "m" },
    choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: finish }],
  })}\n\n`;

/** A server that answers with each of `replies` in turn. One that `neverEnds` goes on with blanks until it is stopped. */
function server(replies: readonly { pieces: readonly object[]; neverEnds?: boolean }[]) {
  const seen = { bodies: [] as string[], stopped: 0 };
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const { pieces, neverEnds } = replies[seen.bodies.length] ?? { pieces: [] };
    seen.bodies.push(String(init?.body));
    const encoder = new TextEncoder();
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const piece = pieces[sent++];
        if (piece) return controller.enqueue(encoder.encode(event(piece)));
        if (neverEnds) {
          // Lets the reader act between two pieces, as a network does.
          await new Promise((resolve) => setImmediate(resolve));
          return controller.enqueue(encoder.encode(event({ content: BLANKS })));
        }
        controller.enqueue(encoder.encode(`${event({ content: "" }, "stop")}data: [DONE]\n\n`));
        controller.close();
      },
      cancel() {
        seen.stopped++;
      },
    });
    init?.signal?.addEventListener("abort", () => seen.stopped++, { once: true });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  return { provider: createProvider(ref, { env, fetch }), seen };
}

const schema = z.strictObject({ route: z.string(), session: z.strictObject({ note: z.string() }), reply: z.string() });
const asked = { system: "", messages: [{ role: "user" as const, content: "Go." }] };
const request = { ...asked, name: "chat_triage", schema };
const json: TextRequest["json"] = { name: "chat_triage", schema };

describe("an answer that turns into blanks", () => {
  it("is stopped, and its open brackets are closed", async () => {
    const { provider, seen } = server([{ pieces: [{ content: '{"a":[1,{"b":"}"' }], neverEnds: true }]);
    const reply = await provider.generateText({ ...asked, json });
    expect(reply.text).toBe('{"a":[1,{"b":"}"}]}');
    expect(reply.finishReason).toBe("stop");
    expect(seen.stopped).toBeGreaterThan(0);
  });

  it("is used when only the bracket was missing", async () => {
    const content = '{"route":"session","session":{"note":"n"},"reply":"r"';
    const { provider, seen } = server([{ pieces: [{ content }], neverEnds: true }]);
    const { value } = await generateObject(provider, request);
    expect(value).toEqual({ route: "session", session: { note: "n" }, reply: "r" });
    expect(seen.bodies).toHaveLength(1);
  });

  it("is corrected in place when the missing bracket put fields where they don't belong", async () => {
    const note = "n".repeat(3_000);
    const misplaced = `{"route":"session","session":{"note":"${note}","reply":"r"}`;
    const changes = [
      { path: "/session", action: "set", value: JSON.stringify({ note: "short" }) },
      { path: "/reply", action: "set", value: '"r"' },
    ];
    const { provider, seen } = server([
      { pieces: [{ content: misplaced }], neverEnds: true },
      { pieces: [{ content: JSON.stringify({ changes }) }] },
    ]);
    const { value, attempts } = await generateObject(provider, request);
    expect(value).toEqual({ route: "session", session: { note: "short" }, reply: "r" });
    expect(attempts).toBe(2);
    expect(seen.bodies[1]).toContain("Parts of your answer don't fit");
    expect(seen.bodies[1]?.length).toBeLessThan(3 * note.length);
  });

  it("is asked for again when it is nothing but blanks", async () => {
    const content = '{"route":"answer","session":{"note":""},"reply":"r"}';
    const { provider } = server([{ pieces: [], neverEnds: true }, { pieces: [{ content }] }]);
    expect((await generateObject(provider, request)).attempts).toBe(2);
  });
});

describe("an answer that isn't stopped", () => {
  it("has less blank space, however long it thinks first", async () => {
    const pieces = [
      { reasoning_content: " ".repeat(3 * MAX_BLANK_RUN) },
      { content: `{"route":"answer",${" ".repeat(MAX_BLANK_RUN - 1)}` },
      { content: '"session":{"note":""},"reply":"r"}' },
    ];
    const { provider, seen } = server([{ pieces }]);
    expect((await generateObject(provider, request)).value.reply).toBe("r");
    expect(seen.bodies).toHaveLength(1);
  });

  it("is text that was not asked for as JSON", async () => {
    const pieces = [{ content: "a" }, { content: " ".repeat(2 * MAX_BLANK_RUN) }, { content: "b" }];
    const { provider } = server([{ pieces }]);
    expect((await provider.generateText(asked)).text).toMatch(/^a\s+b$/);
  });
});

describe("BlankRun", () => {
  it("counts only the blanks at the end, over several pieces", () => {
    const run = new BlankRun();
    expect(run.push(`{${" ".repeat(MAX_BLANK_RUN - 1)}`)).toBe(false);
    expect(run.push(`"a"${" ".repeat(MAX_BLANK_RUN - 1)}`)).toBe(false);
    expect(run.push("\n")).toBe(true);
  });
});

describe("closeJson", () => {
  it.each([
    ["a whole value", '{"a":1} \n', '{"a":1}'],
    ["brackets and escaped quotes in strings", String.raw`{"a":"[\"{"`, String.raw`{"a":"[\"{"}`],
    ["prose before the value", 'Here: [{"a":1', 'Here: [{"a":1}]'],
    ["an unfinished string", '{"a":"b  ', '{"a":"b'],
    ["no value at all", " \n ", ""],
  ])("handles %s", (_case, text, closed) => {
    expect(closeJson(text)).toBe(closed);
  });
});
