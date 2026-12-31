import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore, initHarness, LarkCodeError } from "@larkcode/core";
import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { formatSpecQuestion, resumable } from "./command-utils.js";
import type { Io } from "./io.js";

describe("formatSpecQuestion", () => {
  it("numbers the suggested answers, and asks plainly when there are none", () => {
    expect(formatSpecQuestion("Integers only?", ["Yes"])).toBe(
      "Integers only?\n  1. Yes\n(Type 1 to pick, or type your own answer. Press Enter to let the planner decide.)",
    );
    expect(formatSpecQuestion("Name?", [])).toBe(
      "Name?\n(Type your answer, or press Enter to let the planner decide.)",
    );
  });
});

describe("resumable", () => {
  it("reuses what a step had finished when its model couldn't be reached, and clears it once the step ends", async () => {
    const root = await mkdtemp(join(tmpdir(), "larkcode-cli-"));
    onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    await initHarness(root);
    const io: Io = { cwd: root, env: {}, out: () => {}, err: () => {} };
    const model = scriptedProvider(["the code"]);
    const ask = { system: "You write.", messages: [{ role: "user" as const, content: "Write it." }] };

    const cause = new ProviderRequestError("fake:model", "usage limit reached");
    const failed = resumable(root, io, "Write it", async (journal) => {
      await journal.provider(model.provider).generateText(ask);
      throw new LarkCodeError("The explainer model failed.", { cause });
    });
    await expect(failed).rejects.toThrow("The explainer model failed.");
    const again = await resumable(root, io, "Write it", (journal) =>
      journal.provider(model.provider).generateText(ask),
    );

    expect(again.text).toBe("the code");
    expect(model.requests).toHaveLength(1);
    expect(await new HarnessStore(root).tryReadResumeJournal()).toBeUndefined();
  });
});
