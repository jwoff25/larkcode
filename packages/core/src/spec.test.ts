import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider } from "@stepwise/providers";
import { scriptedProvider } from "@stepwise/providers/testing";
import { describe, expect, it } from "vitest";
import { StepwiseError } from "./errors.js";
import { initHarness } from "./init.js";
import { renderSpec, type SpecDraft, writeSpec } from "./spec.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

async function project(): Promise<{ root: string; store: HarnessStore }> {
  const root = await tempDir();
  await initHarness(root);
  await writeFile(join(root, "README.md"), "# Words\nA tiny tool.\n");
  return { root, store: new HarnessStore(root) };
}

const only = (provider: ModelProvider) => () => provider;
const draft = specDraftFixture({ build: ["node", "build.mjs"], test: ["node", "--test"] });

describe("writeSpec", () => {
  it("asks the planner's questions, writes spec.md, request.md and the checks, and moves to SPEC_REVIEW", async () => {
    const { root, store } = await project();
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ questions: ["Count lines too?", "Which file encoding?"] }),
      JSON.stringify(draft),
    ]);
    const asked: string[] = [];
    const ask = async (question: string) => {
      asked.push(question);
      return question.startsWith("Count") ? "No" : "  ";
    };

    const result = await writeSpec(
      root,
      { kind: "request", request: "count words" },
      { providerFor: only(provider), ask },
    );

    expect(asked).toEqual(["Count lines too?", "Which file encoding?"]);
    expect(result.answers).toEqual([
      { question: "Count lines too?", answer: "No" },
      { question: "Which file encoding?", answer: "(no answer: use your judgement and record it as an assumption)" },
    ]);
    expect(requests[0]?.messages[0]?.content).toContain('<file path="README.md">\n# Words');
    expect(requests[0]?.messages[0]?.content).not.toContain(".harness");
    expect(requests[1]?.messages[0]?.content).toContain("Q: Count lines too?\nA: No");
    expect(await store.readText(HARNESS_FILES.spec)).toBe(renderSpec(result.draft, "count words"));
    expect(await store.readText(HARNESS_FILES.request)).toBe("count words\n");
    expect((await store.readConfig()).checks).toEqual({ build: ["node", "build.mjs"], test: ["node", "--test"] });
    expect((await store.readCursor()).phase).toBe("SPEC_REVIEW");
    expect((await store.readLog()).at(-1)).toMatchObject({ type: "transition", from: "SPEC", to: "SPEC_REVIEW" });
  });

  it("skips the questions when nobody can answer them", async () => {
    const { root } = await project();
    const { provider, requests } = scriptedProvider([JSON.stringify(draft)]);

    const result = await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider) });

    expect(requests).toHaveLength(1);
    expect(result.answers).toEqual([]);
  });

  it("revises from feedback, keeping the user's edits in view and their check timeout", async () => {
    const { root, store } = await project();
    await writeSpec(
      root,
      { kind: "request", request: "count words" },
      { providerFor: only(scriptedProvider([JSON.stringify(draft)]).provider) },
    );
    await store.writeText(HARNESS_FILES.spec, "# Word counter\n\nUSER EDIT: support stdin.\n");
    const config = await store.readConfig();
    await store.writeConfig({ ...config, checks: { build: ["node", "user-build.mjs"], timeoutMs: 5000 } });
    const revised = { ...draft, title: "Word counter v2", checks: { test: ["node", "--test"] } };
    const { provider, requests } = scriptedProvider([JSON.stringify(revised)]);

    await writeSpec(root, { kind: "feedback", feedback: "also count lines" }, { providerFor: only(provider) });

    const prompt = requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("Request: count words");
    expect(prompt).toContain("USER EDIT: support stdin.");
    expect(prompt).toContain("Revise it to address this feedback: also count lines");
    expect(prompt).toContain(
      'The current check commands (the user may have edited them too; keep them unless the feedback says otherwise): {"build":["node","user-build.mjs"]}',
    );
    expect(await store.readText(HARNESS_FILES.spec)).toMatch(/^# Word counter v2\n/);
    expect((await store.readConfig()).checks).toEqual({ test: ["node", "--test"], timeoutMs: 5000 });
    expect((await store.readCursor()).phase).toBe("SPEC_REVIEW");
  });

  it("refuses feedback before a spec exists, without calling the model", async () => {
    const { root } = await project();
    const { provider, requests } = scriptedProvider([]);

    const error = await writeSpec(root, { kind: "feedback", feedback: "x" }, { providerFor: only(provider) }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(StepwiseError);
    expect(String(error)).toMatch(/Can't revise the spec now: the session is at SPEC\. Run "stepwise spec/);
    expect(requests).toEqual([]);
  });
});

describe("renderSpec", () => {
  it("renders every section, quoting the request and showing unset checks", () => {
    const value: SpecDraft = {
      title: "T",
      goal: "G",
      design: "D",
      assumptions: [],
      outOfScope: ["X"],
      decisions: [{ decision: "A", reason: "B" }],
      checks: { test: ["npm", "test"] },
    };
    expect(renderSpec(value, "line one\nline two")).toBe(
      `${[
        "# T",
        "> **Request**\n>\n> line one\n> line two",
        "## Goal\n\nG",
        "## Design\n\nD",
        "## Assumptions\n\n_None._",
        "## Out of scope\n\n- X",
        "## Checks\n\nThese run in a temporary copy of the project to check the answer key and that every chunk builds. Change them under `checks` in `.harness/config.json`.\n\n- setup: not set\n- build: not set\n- test: `npm test`",
        "## Decisions log\n\n- **A**: B",
      ].join("\n\n")}\n`,
    );
  });
});
