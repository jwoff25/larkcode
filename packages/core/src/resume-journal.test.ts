import { type ModelProvider, ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { ChatTrigger } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import type { CheckOutcome } from "./checks.js";
import { LarkCodeError } from "./errors.js";
import { initHarness } from "./init.js";
import { moveTo } from "./phases.js";
import { ResumeJournal } from "./resume-journal.js";
import { HarnessStore } from "./store.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const PLAN: ChatTrigger = { type: "action", label: "Write the plan" };
const QUESTION: ChatTrigger = { type: "message", text: "What does sum do?", mode: "code" };
const ask = (provider: ModelProvider, content: string) =>
  provider.generateText({ system: "You plan.", messages: [{ role: "user", content }] });

async function project(): Promise<{ root: string; store: HarnessStore }> {
  const root = await tempDir();
  await initHarness(root);
  return { root, store: new HarnessStore(root) };
}

describe("ResumeJournal", () => {
  it("replays the replies an interrupted step had, in order, and asks the model only for the rest", async () => {
    const { root, store } = await project();
    const first = new AbortController();
    const journal = await ResumeJournal.open(root, { trigger: PLAN, signal: first.signal });
    const model = scriptedProvider(["one", "two", { text: "cut short" }]);
    const wrapped = journal.provider(model.provider);
    expect((await ask(wrapped, "a")).text).toBe("one");
    expect((await ask(wrapped, "a")).text).toBe("two"); // the same request again is a separate entry
    const third = ask(wrapped, "b");
    first.abort();
    await third;
    await journal.finish();
    expect(Object.keys((await store.tryReadResumeJournal())?.entries ?? {})).toHaveLength(2);

    const again = await ResumeJournal.open(root, { trigger: PLAN, signal: new AbortController().signal });
    const fresh = scriptedProvider(["three"]);
    const rewrapped = again.provider(fresh.provider);
    expect((await ask(rewrapped, "a")).text).toBe("one");
    expect((await ask(rewrapped, "a")).text).toBe("two");
    expect((await ask(rewrapped, "b")).text).toBe("three");
    expect(fresh.requests).toHaveLength(1);
    expect(again.reusedCount).toBe(2);
  });

  it("replays a reply's token counts, so a chunk that goes on knows what it has cost", async () => {
    const { root } = await project();
    const usage = { inputTokens: 900, outputTokens: 20, cacheReadTokens: 100 };
    const first = new AbortController();
    const journal = await ResumeJournal.open(root, { trigger: PLAN, signal: first.signal });
    await ask(journal.provider(scriptedProvider([{ text: "one", usage }]).provider), "a");
    first.abort();
    await journal.finish();

    const again = await ResumeJournal.open(root, { trigger: PLAN, signal: new AbortController().signal });
    expect((await ask(again.provider(scriptedProvider([]).provider), "a")).usage).toEqual(usage);
  });

  it("keys replies by model, so another model is asked afresh", async () => {
    const { root } = await project();
    const interrupted = new AbortController();
    const journal = await ResumeJournal.open(root, { trigger: PLAN, signal: interrupted.signal });
    await ask(journal.provider(scriptedProvider(["one"]).provider), "a");
    interrupted.abort();
    await journal.finish();
    const signal = new AbortController().signal;

    const again = await ResumeJournal.open(root, { trigger: PLAN, signal });
    const other = scriptedProvider(["fresh"]);
    const provider: ModelProvider = { ...other.provider, id: "other:model" };
    expect((await ask(again.provider(provider), "a")).text).toBe("fresh");
  });

  it("replays saved reasoning and answers, and remembers check runs", async () => {
    const { root } = await project();
    const interrupted = new AbortController();
    const signal = new AbortController().signal;
    const journal = await ResumeJournal.open(root, { trigger: PLAN, signal: interrupted.signal });
    const thinking: ModelProvider = {
      ...scriptedProvider([]).provider,
      generateText: async (request) => {
        request.onReasoning?.("Thinking it over.");
        return { text: "{}", usage: {}, finishReason: "stop", warnings: [] };
      },
    };
    await ask(journal.provider(thinking), "a");
    expect(await journal.answer("Words only?", ["Yes", "No"], async () => "Yes")).toEqual({
      answer: "Yes",
      isSaved: false,
    });
    const passed: CheckOutcome = { ok: true, passed: ["build"], skipped: ["setup", "test"] };
    expect(await journal.checks.remember("tree-1", async () => passed)).toEqual(passed);
    interrupted.abort();
    await journal.finish();

    const again = await ResumeJournal.open(root, { trigger: PLAN, signal });
    let reasoning = "";
    await again.provider(scriptedProvider([]).provider).generateText({
      system: "You plan.",
      messages: [{ role: "user", content: "a" }],
      onReasoning: (delta) => {
        reasoning += delta;
      },
    });
    expect(reasoning).toBe("Thinking it over.");
    expect(await again.answer("Words only?", ["Yes", "No"], async () => "never asked")).toEqual({
      answer: "Yes",
      isSaved: true,
    });
    expect(await again.checks.remember("tree-1", async () => ({ ...passed, passed: [] }))).toEqual(passed);
  });

  it("is removed once the session moves on", async () => {
    const { root, store } = await project();
    const interrupted = new AbortController();
    const journal = await ResumeJournal.open(root, { trigger: PLAN, signal: interrupted.signal });
    await ask(journal.provider(scriptedProvider(["one"]).provider), "a");
    interrupted.abort();
    await journal.finish();
    expect(await store.tryReadResumeJournal()).toBeDefined();

    const resumed = await ResumeJournal.open(root, { trigger: PLAN, signal: new AbortController().signal });
    await ask(resumed.provider(scriptedProvider([]).provider), "a");
    await moveTo(store, await store.readCursor(), "SPEC_REVIEW", { now: () => new Date() });
    await resumed.finish();

    expect(await store.tryReadResumeJournal()).toBeUndefined();
  });

  it("keeps an interrupted step's work when another step finishes without moving the session", async () => {
    const { root, store } = await project();
    const interrupted = new AbortController();
    const plan = await ResumeJournal.open(root, { trigger: PLAN, signal: interrupted.signal });
    await ask(plan.provider(scriptedProvider(["plan reply"]).provider), "plan");
    interrupted.abort();
    await plan.finish();

    // A question answered in the chat: its own reply goes, the plan's stays, and so does the plan's trigger.
    const question = await ResumeJournal.open(root, { trigger: QUESTION, signal: new AbortController().signal });
    await ask(question.provider(scriptedProvider(["answer"]).provider), "question");
    await question.finish();

    const saved = await store.tryReadResumeJournal();
    expect(saved?.trigger).toEqual(PLAN);
    expect(Object.keys(saved?.entries ?? {})).toHaveLength(1);
  });

  it("drops a step's work when it fails, so running it again asks the model afresh", async () => {
    const { root, store } = await project();
    const journal = await ResumeJournal.open(root, { trigger: PLAN, signal: new AbortController().signal });
    await ask(journal.provider(scriptedProvider(["bad reply"]).provider), "a");
    await journal.finish();
    expect(await store.tryReadResumeJournal()).toBeUndefined();
  });

  it("keeps a step's work when its model can't be reached, but not when the API refuses the request", async () => {
    const { root, store } = await project();
    const signal = new AbortController().signal;
    const failWith = async (isRefused: boolean) => {
      const journal = await ResumeJournal.open(root, { trigger: PLAN, signal });
      await ask(journal.provider(scriptedProvider(["one"]).provider), "a");
      const cause = new ProviderRequestError("fake:model", "usage limit reached", { isRefused });
      await journal.finish(new LarkCodeError("The explainer model failed.", { cause }));
    };
    await failWith(true);
    expect(await store.tryReadResumeJournal()).toBeUndefined();
    await failWith(false);

    const again = await ResumeJournal.open(root, { trigger: PLAN, signal });
    expect((await ask(again.provider(scriptedProvider([]).provider), "a")).text).toBe("one");
  });

  it("replays how a single command ended, since its output is never the same twice", async () => {
    const { root } = await project();
    const interrupted = new AbortController();
    const journal = await ResumeJournal.open(root, { trigger: PLAN, signal: interrupted.signal });
    const first = { exitCode: 1, timedOut: false, output: "1 test failed after 0.012 seconds" };
    expect(await journal.checks.rememberCommand("tree-1", async () => first)).toEqual(first);
    interrupted.abort();
    await journal.finish();

    const again = await ResumeJournal.open(root, { trigger: PLAN, signal: new AbortController().signal });
    const second = { ...first, output: "1 test failed after 0.034 seconds" };
    expect(await again.checks.rememberCommand("tree-1", async () => second)).toEqual(first);
  });
});
