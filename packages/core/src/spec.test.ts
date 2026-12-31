import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { HLD_CHANGES_RULE } from "./changes-only.js";
import { viewportsFor } from "./design-review.js";
import { LarkCodeError } from "./errors.js";
import { initHarness } from "./init.js";
import type { PageRenderer } from "./page-audit.js";
import {
  answersNote,
  hldNote,
  missingDiagrams,
  renderSpec,
  resolveSuggestedAnswer,
  SpecDiagramSchema,
  type SpecDraft,
  SpecDraftSchema,
  SpecQuestionsSchema,
  writeSpec,
} from "./spec.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { PNG_BASE64, specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

async function project(): Promise<{ root: string; store: HarnessStore }> {
  const root = await tempDir();
  await initHarness(root);
  await writeFile(join(root, "README.md"), "# Words\nA tiny tool.\n");
  return { root, store: new HarnessStore(root) };
}

const only = (provider: ModelProvider) => () => provider;
const draft = specDraftFixture({ build: ["node", "build.mjs"], test: ["node", "--test"] });

/** `draft`, long enough that correcting it beats writing it again. */
const longDraft = { ...draft, background: "Teachers count words by hand today. ".repeat(80).trim() };

describe("writeSpec", () => {
  it("asks the planner's questions, writes spec.md, request.md and the checks, and moves to SPEC_REVIEW", async () => {
    const { root, store } = await project();
    const { provider, requests } = scriptedProvider([
      JSON.stringify({
        questions: [
          { question: "Count lines too?", suggestions: ["Words only", "Words and lines"] },
          { question: "Which file encoding?", suggestions: [] },
        ],
      }),
      JSON.stringify(draft),
    ]);
    const asked: [string, readonly string[]][] = [];
    const ask = async (question: string, suggestions: readonly string[]) => {
      asked.push([question, suggestions]);
      return question.startsWith("Count") ? " 1 " : "  ";
    };

    const result = await writeSpec(
      root,
      { kind: "request", request: "count words" },
      { providerFor: only(provider), ask },
    );

    expect(asked).toEqual([
      ["Count lines too?", ["Words only", "Words and lines"]],
      ["Which file encoding?", []],
    ]);
    expect(result.answers).toEqual([
      { question: "Count lines too?", answer: "Words only" },
      { question: "Which file encoding?", answer: "(no answer: use your judgement and record it as an assumption)" },
    ]);
    expect(requests[0]?.messages[0]?.content).toContain('<file path="README.md">\n# Words');
    expect(requests[0]?.messages[0]?.content).not.toContain('<file path=".harness');
    expect(requests[0]?.messages[0]?.content).not.toMatch(/^\.harness\/\S/m);
    expect(requests[1]?.messages[0]?.content).toContain("Q: Count lines too?\nA: Words only");
    expect(requests[0]?.system).toContain("suggest 2 to 4 short answers");
    expect(await store.readText(HARNESS_FILES.spec)).toBe(
      renderSpec(result.draft, "count words", ["Count lines too? “Words only”"]),
    );
    expect(await store.readText(HARNESS_FILES.request)).toBe("count words\n");
    expect((await store.readConfig()).checks).toEqual({ build: ["node", "build.mjs"], test: ["node", "--test"] });
    expect((await store.readCursor()).phase).toBe("SPEC_REVIEW");
    expect((await store.readLog()).at(-1)).toMatchObject({ type: "transition", from: "SPEC", to: "SPEC_REVIEW" });
  });

  it("keeps settings the user saved while the spec was being written", async () => {
    const { root, store } = await project();
    const { provider } = scriptedProvider([
      JSON.stringify({ questions: [{ question: "Count lines too?", suggestions: [] }] }),
      JSON.stringify(draft),
    ]);
    const planner = { provider: "anthropic", model: "claude-sonnet-5-6" } as const;
    const ask = async () => {
      const config = await store.readConfig();
      await store.writeConfig({ ...config, models: { planner }, checks: { timeoutMs: 5000 } });
      return "Yes";
    };

    await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider), ask });

    const config = await store.readConfig();
    expect(config.models).toEqual({ planner });
    expect(config.checks).toEqual({ build: ["node", "build.mjs"], test: ["node", "--test"], timeoutMs: 5000 });
  });

  it("shows attached images to the planner while it asks its questions and writes the spec", async () => {
    const { root } = await project();
    const { provider, requests } = scriptedProvider([JSON.stringify({ questions: [] }), JSON.stringify(draft)]);
    const image = { mediaType: "image/png", data: "iVBORw0KGgo=" };

    await writeSpec(
      root,
      { kind: "request", request: "build this page" },
      { providerFor: only(provider), ask: async () => "", images: [image] },
    );

    expect(requests.map((r) => r.messages[0]?.images)).toEqual([[image], [image]]);
  });

  it("keeps the design system and design references, and sends a palette that fails contrast back once", async () => {
    const { root, store } = await project();
    const system = {
      kit: "plain CSS: tokens as custom properties",
      colors: [
        { name: "Paper", hex: "#ffffff", role: "background", scheme: "light" },
        { name: "Fog", hex: "#c0c0c0", role: "text", scheme: "light" },
        { name: "Lark", hex: "#b45309", role: "primary", scheme: "light" },
      ],
      fonts: { heading: "Inter", body: "Inter", mono: null },
      typeScale: [14, 16, 20],
      spacing: [4, 8, 16],
      radius: [6],
    };
    const faint = { ...draft, designDirection: "Quiet.", designSystem: system };
    const fixed = {
      ...faint,
      designSystem: {
        ...system,
        colors: system.colors.map((c) => (c.name === "Fog" ? { ...c, name: "Ink", hex: "#1f2937" } : c)),
      },
    };
    const { provider, requests } = scriptedProvider([JSON.stringify(faint), JSON.stringify(fixed)]);
    const renderPage: PageRenderer = {
      capture: async (_url, { viewports }) =>
        viewports.map((viewport) => ({
          viewport,
          screenshot: { mediaType: "image/png", data: PNG_BASE64 },
          audit: {},
          consoleErrors: [],
        })),
    };
    const image = { mediaType: "image/png", data: "iVBORw0KGgo=" };

    await writeSpec(
      root,
      { kind: "request", request: "a web app for scores, styled like https://example.com/scores" },
      { providerFor: only(provider), images: [image], renderPage },
    );

    expect(requests[0]?.messages[0]?.images).toEqual([image, { mediaType: "image/png", data: PNG_BASE64 }]);
    expect(requests[0]?.messages[0]?.content).toContain(
      "Design references (the look the user wants):\n- a picture the user attached (attached to this message)\n" +
        "- a screenshot of https://example.com/scores (attached to this message)",
    );
    expect(requests[1]?.messages.at(-1)?.content).toMatch(/The design system's palette fails contrast: Fog \(#c0c0c0/);
    const design = await store.readDesign();
    expect(design.system?.colors[1]?.hex).toBe("#1f2937");
    expect(design.references.map((r) => r.source)).toEqual(["attachment", "https://example.com/scores"]);
    const spec = await store.readText(HARNESS_FILES.spec);
    expect(spec).toContain("## Design direction\n\nQuiet.\n\n### Design system\n\n**Kit:** plain CSS");
  });

  it("keeps the whole approved design system for the next task, whose HLD shows only what it uses", async () => {
    const { root, store } = await project();
    const colors = [
      { name: "Paper", hex: "#ffffff", role: "background" as const, scheme: "light" as const },
      { name: "Ink", hex: "#1f2937", role: "text" as const, scheme: "light" as const },
      { name: "Lark", hex: "#b45309", role: "primary" as const, scheme: "light" as const },
      { name: "Coral", hex: "#ff8a73", role: "accent" as const, scheme: "light" as const },
    ];
    const system = {
      kit: "plain CSS",
      colors,
      fonts: { heading: "Inter", body: "Inter", mono: null },
      typeScale: [14, 16, 20],
      spacing: [4, 8, 16],
      radius: [6],
    };
    await store.writeDesign({ system, references: [] });
    const retyped = { ...draft, designDirection: "Quiet.", designSystem: { ...system, colors: colors.slice(0, 3) } };
    const { provider, requests } = scriptedProvider([JSON.stringify(retyped), JSON.stringify(draft)]);

    await writeSpec(
      root,
      { kind: "request", request: "fix the web page" },
      { providerFor: only(provider), quick: true },
    );

    expect(requests[0]?.messages[0]?.content).toContain(
      `The project already has this design system, which the user approved.`,
    );
    expect(await store.readDesign()).toEqual({ system, references: [], isContinued: true });
    expect(await store.readText(HARNESS_FILES.spec)).not.toContain("#ff8a73");

    const revised = scriptedProvider([JSON.stringify(retyped)]);
    await writeSpec(
      root,
      { kind: "feedback", feedback: "quieter" },
      { providerFor: only(revised.provider), quick: true },
    );
    expect(await store.readDesign()).toEqual({ system, references: [], isContinued: true });
  });

  it("writes no design for work without a user interface", async () => {
    const { root, store } = await project();
    const { provider } = scriptedProvider([JSON.stringify(draft)]);
    await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider) });
    expect(await store.readDesign()).toEqual({ system: null, references: [] });
  });

  it("describes only what changes in a project that already has a program, without forcing a diagram", async () => {
    const { root, store } = await project();
    await writeFile(join(root, "count.mjs"), "console.log(0);\n");
    const change = {
      ...draft,
      existingStack: "Node.js with its own test runner.",
      techStack: [{ area: "Cache", choice: "Redis", reason: "Counts are shared." }],
      diagrams: [],
    };
    const { provider, requests } = scriptedProvider([JSON.stringify(change)]);

    await writeSpec(root, { kind: "request", request: "cache the counts" }, { providerFor: only(provider) });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.messages[0]?.content).toContain(HLD_CHANGES_RULE);
    expect(await store.readText(HARNESS_FILES.spec)).toContain(
      "## Suggested tech stack\n\n**Already in the project, unchanged:** Node.js with its own test runner.\n\n" +
        "| Area | Choice | Why |\n| --- | --- | --- |\n| Cache | Redis | Counts are shared. |\n\n",
    );
  });

  it("asks for the whole design, with its diagram, in a project without a program", async () => {
    const { root } = await project();
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ ...draft, diagrams: [] }),
      JSON.stringify(draft),
    ]);

    await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider) });

    expect(requests[0]?.messages[0]?.content).not.toContain(HLD_CHANGES_RULE);
    expect(requests[1]?.messages.at(-1)?.content).toContain("The HLD needs an architecture diagram");
  });

  it("skips the questions when nobody can answer them", async () => {
    const { root } = await project();
    const { provider, requests } = scriptedProvider([JSON.stringify(draft)]);

    const result = await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider) });

    expect(requests).toHaveLength(1);
    expect(result.answers).toEqual([]);
  });

  it("shows the planner the check commands an earlier task left, to be kept", async () => {
    const { root, store } = await project();
    const checks = { preview: { command: ["npm", "run", "dev"], url: "http://localhost:{port}/" } };
    await store.writeConfig({ ...(await store.readConfig()), checks });
    const { provider, requests } = scriptedProvider([JSON.stringify(draft)]);

    await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider) });

    expect(requests[0]?.messages[0]?.content).toContain(
      `LarkCode already runs these check commands in the project. Return them as they are, word for word, unless the request changes how the project is built, tested or started: ${JSON.stringify(checks)}`,
    );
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

  it("corrects its own HLD in place when the user gives feedback without editing it", async () => {
    const { root, store } = await project();
    await writeSpec(
      root,
      { kind: "request", request: "count words" },
      { providerFor: only(scriptedProvider([JSON.stringify(longDraft)]).provider) },
    );
    const correction = { changes: [{ path: "/title", action: "set", value: '"Word and line counter"' }] };
    const { provider, requests } = scriptedProvider([JSON.stringify(correction), JSON.stringify(correction)]);

    const { draft: revised } = await writeSpec(
      root,
      { kind: "feedback", feedback: "also count lines" },
      { providerFor: only(provider) },
    );

    expect(requests[0]?.json?.name).toBe("spec_repair");
    expect(requests[0]?.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(requests[0]?.messages.at(-1)?.content).toContain("Their feedback: also count lines");
    expect(revised.title).toBe("Word and line counter");
    expect(revised.background).toBe(longDraft.background);
    expect(await store.readText(HARNESS_FILES.spec)).toMatch(/^# Word and line counter\n/);
    // The corrected HLD is the one the next feedback starts from.
    await writeSpec(root, { kind: "feedback", feedback: "again" }, { providerFor: only(provider) });
    expect(requests[1]?.messages[1]?.content).toContain("Word and line counter");
  });

  it("keeps the user's answers and feedback in the HLD in their words, through every revision", async () => {
    const { root, store } = await project();
    const questions = [
      { question: "Which files?", suggestions: ["Text files"] },
      { question: "Which language?", suggestions: ["Rust"] },
    ];
    const first = scriptedProvider([JSON.stringify({ questions, views: null }), JSON.stringify(longDraft)]);
    const replies = ["Only *.txt,\nnever hidden ones", ""];
    await writeSpec(
      root,
      { kind: "request", request: "count words" },
      { providerFor: only(first.provider), ask: async () => replies.shift() ?? "" },
    );
    const answered = "## What you asked for since\n\n- Which files? “Only *.txt, never hidden ones”\n";
    expect(await store.readText(HARNESS_FILES.spec)).toContain(`${answered}\n## Description`);

    const correction = JSON.stringify({ changes: [{ path: "/title", action: "set", value: '"Counter"' }] });
    const second = scriptedProvider([correction, correction]);
    for (const feedback of ["also count lines", "and bytes"]) {
      await writeSpec(root, { kind: "feedback", feedback }, { providerFor: only(second.provider) });
    }
    // Still corrected in place: the words the HLD gained don't count as the user's edits.
    expect(second.requests.map((request) => request.json?.name)).toEqual(["spec_repair", "spec_repair"]);
    expect(await store.readText(HARNESS_FILES.spec)).toContain(
      `${answered}- Feedback on the HLD: “also count lines”\n- Feedback on the HLD: “and bytes”\n\n## Description`,
    );
  });

  it("asks once more when a full HLD leaves out its architecture diagram", async () => {
    const { root, store } = await project();
    const bare = { ...draft, diagrams: [] };
    const { provider, requests } = scriptedProvider([JSON.stringify(bare), JSON.stringify(draft)]);

    const result = await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider) });

    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages[1]?.role).toBe("assistant");
    expect(JSON.parse(requests[1]?.messages[1]?.content as string)).toEqual({
      ...bare,
      designDirection: "",
      designSystem: null,
      views: [],
      mocks: [],
      skills: [],
    });
    expect(requests[1]?.messages[2]?.content).toMatch(/HLD needs an architecture diagram/);
    expect(result.draft.diagrams).toHaveLength(1);
    expect(await store.readText(HARNESS_FILES.spec)).toContain("### Figure 1: Word counter parts\n\n```mermaid\n");
  });

  it("asks once more for screen mocks when a full HLD has a design direction without them", async () => {
    const { root, store } = await project();
    const styled = { ...draft, designDirection: "Sea glass and slate." };
    const mock = {
      screen: "Word count",
      caption: "The count for one file.",
      views: ["desktop"],
      html: "<html><body><h1>1,204 words</h1></body></html>",
    };
    const { provider, requests } = scriptedProvider([
      JSON.stringify(styled),
      JSON.stringify({ ...styled, mocks: [mock] }),
    ]);

    await writeSpec(root, { kind: "request", request: "a page that counts words" }, { providerFor: only(provider) });

    expect(requests[0]?.system).toContain("mocks: for work with a user interface");
    expect(requests[1]?.messages[2]?.content).toMatch(/design direction but no mocks/);
    expect(await store.readText(HARNESS_FILES.spec)).toContain("### Mock 1: Word count\n\n```mock desktop\n");
  });

  it("asks which views to support, and has every mock drawn in the ones the user wants", async () => {
    const { root, store } = await project();
    const mock = { screen: "Count", caption: "The count.", html: "<style>@media (max-width: 600px) {}</style>" };
    const page = (views: string[]) => ({
      ...draft,
      designDirection: "Slate.",
      views: ["desktop", "mobile"],
      mocks: [{ ...mock, views }],
    });
    const views = { question: "Which screens should it work on?", suggestions: ["Desktop and phone", "Desktop only"] };
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ questions: [], views }),
      JSON.stringify(page(["desktop"])),
      JSON.stringify(page(["desktop", "mobile"])),
    ]);

    const { answers } = await writeSpec(
      root,
      { kind: "request", request: "a page that counts words" },
      { providerFor: only(provider), ask: async () => "1" },
    );

    expect(answers).toEqual([{ question: views.question, answer: "Desktop and phone" }]);
    expect(requests[2]?.messages[2]?.content).toMatch(/“Count” leave out the mobile view/);
    const spec = await store.readText(HARNESS_FILES.spec);
    expect(spec).toContain("**Views:** desktop, mobile\n\n### Mock 1: Count\n\n```mock desktop mobile\n");
    expect(viewportsFor(spec).map((viewport) => viewport.name)).toEqual(["desktop", "mobile"]);
  });

  it("has the planner look at its mocks in every view, and fix what is wrong before the user sees them", async () => {
    const { root, store } = await project();
    const mock = (html: string) => ({
      screen: "Count",
      caption: "The count.",
      views: ["desktop", "mobile"],
      html: `<style>@media (max-width: 600px) {}</style>${html}`,
    });
    const page = (html: string) =>
      JSON.stringify({ ...draft, designDirection: "Slate.", views: ["desktop", "mobile"], mocks: [mock(html)] });
    const seen = { picture: "“Count”, mobile view", problem: "White stripes.", fix: "Fill the wall." };
    const { provider, requests } = scriptedProvider([
      page("<p>first</p>"),
      JSON.stringify({ pictures: [], problems: [seen] }),
      page("<p>second</p>"),
    ]);
    // The measured fault is on the phone, and one is left after the fix.
    let opened = 0;
    const renderPage: PageRenderer = {
      capture: async (_url, { viewports }) =>
        viewports.map((viewport) => ({
          viewport,
          screenshot: { mediaType: "image/png", data: PNG_BASE64 },
          audit: {
            ...{
              width: viewport.width,
              scrollWidth: viewport.width,
              textLength: 9,
              mediaCount: 0,
              imagesWithoutAlt: 0,
            },
            ...{ lowContrast: [], smallTargets: [], texts: [] },
            ...{ colors: {}, fonts: {}, fontSizes: {}, radii: {}, spacings: {} },
            overlapping: ++opened % 2 === 0 ? [{ element: "p", text: `For ${opened}`, over: "Start" }] : [],
          },
          consoleErrors: [],
        })),
    };
    const notes: string[] = [];

    await withActivity(
      (activity) => activity.isNote && notes.push(activity.message),
      () =>
        writeSpec(
          root,
          { kind: "request", request: "a page that counts words" },
          { providerFor: only(provider), renderPage },
        ),
    );

    expect(requests).toHaveLength(3);
    expect(requests[1]?.messages[0]?.images).toHaveLength(2);
    expect(requests[1]?.messages[0]?.content).toContain("1. “Count”, desktop view\n2. “Count”, mobile view");
    const fix = requests[2]?.messages.at(-1)?.content;
    expect(fix).toContain("Mock “Count”: Texts are on top of each other at the mobile width (390px)");
    expect(fix).toContain("White stripes. Fix: Fill the wall.");
    expect(await store.readText(HARNESS_FILES.spec)).toContain("<p>second</p>");
    expect(notes.find((note) => note.startsWith("Still open in the mocks"))).toContain('"For 4" and "Start"');
  });

  it("asks for the views when it revises an HLD that has mocks but doesn't say, unless the feedback does", async () => {
    const { root, store } = await project();
    const mock = { screen: "Count", caption: "The count.", views: ["desktop"], html: "<h1>4</h1>" };
    const old = { ...draft, designDirection: "Slate.", mocks: [mock] };
    const listed = JSON.stringify({ ...old, views: ["desktop"] });
    const { provider, requests } = scriptedProvider([JSON.stringify(old), JSON.stringify(old), listed, listed]);
    const asked: string[] = [];
    const ask = async (question: string) => {
      asked.push(question);
      return "3";
    };
    const revise = (feedback: string) =>
      writeSpec(root, { kind: "feedback", feedback }, { providerFor: only(provider), ask });
    await writeSpec(root, { kind: "request", request: "a page that counts words" }, { providerFor: only(provider) });

    await revise("Add a phone view");
    expect(asked).toEqual([]);
    const { answers } = await revise("Use a serif");
    expect(answers).toEqual([
      { question: expect.stringContaining("Which should it support?"), answer: "Desktop only" },
    ]);
    expect(requests[2]?.messages[0]?.content).toContain("A: Desktop only");
    expect(await store.readText(HARNESS_FILES.spec)).toContain("**Views:** desktop");
    await revise("Use a sans");
    expect(asked).toHaveLength(1);
  });

  it("doesn't ask for screen mocks in a quick change", async () => {
    const { root } = await project();
    const styled = { ...draft, designDirection: "Sea glass and slate." };
    const { provider, requests } = scriptedProvider([JSON.stringify(styled)]);

    await writeSpec(
      root,
      { kind: "request", request: "tint the header" },
      { providerFor: only(provider), quick: true },
    );

    expect(requests).toHaveLength(1);
  });

  it("keeps the first spec when the second try for diagrams fails", async () => {
    const { root, store } = await project();
    const bare = { ...draft, diagrams: [] };
    const { provider } = scriptedProvider([JSON.stringify(bare), "not json", "not json", "not json", "not json"]);

    const result = await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider) });

    expect(result.draft.diagrams).toEqual([]);
    expect((await store.readCursor()).phase).toBe("SPEC_REVIEW");
  });

  it("doesn't ask for diagrams in a quick change", async () => {
    const { root } = await project();
    const { provider, requests } = scriptedProvider([JSON.stringify({ ...draft, diagrams: [] })]);

    await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider), quick: true });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.messages[0]?.content).toContain("The architecture diagram is optional for a quick change");
  });

  it("lets the planner search and read files a large project's snapshot leaves out", async () => {
    const { root } = await project();
    await writeFile(join(root, "big.ts"), `export function countWords() {}\n${"// filler\n".repeat(6000)}`);
    const tools = [{ tool: "search", path: "", pattern: "countWords", startLine: 0, endLine: 0 }];
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ tools }),
      JSON.stringify({ tools: [] }),
      JSON.stringify({ ...draft, diagrams: [] }),
    ]);

    await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider), quick: true });

    expect(requests).toHaveLength(3);
    expect(requests[2]?.messages[0]?.content).toContain("Only the files that looked relevant are shown.");
    expect(requests[2]?.messages[0]?.content).toContain("big.ts:1: export function countWords() {}");
  });

  it("gives the planner the writing principles and the diagram rules", async () => {
    const { root } = await project();
    const { provider, requests } = scriptedProvider([JSON.stringify(draft)]);

    await writeSpec(root, { kind: "request", request: "count words" }, { providerFor: only(provider) });

    expect(requests[0]?.system).toContain("How to write");
    expect(requests[0]?.system).toContain("The description is a problem statement");
    expect(requests[0]?.system).toContain("never by file, class or function");
  });

  it("refuses feedback before a spec exists, without calling the model", async () => {
    const { root } = await project();
    const { provider, requests } = scriptedProvider([]);

    const error = await writeSpec(root, { kind: "feedback", feedback: "x" }, { providerFor: only(provider) }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(LarkCodeError);
    expect(String(error)).toMatch(/Can't revise the spec now: the session is at SPEC\. Run "larkcode hld/);
    expect(requests).toEqual([]);
  });
});

describe("resolveSuggestedAnswer", () => {
  const suggestions = ["React", "Vue", "Svelte"];

  it("reads a bare choice number as that suggestion", () => {
    expect(resolveSuggestedAnswer("2", suggestions)).toBe("Vue");
    expect(resolveSuggestedAnswer(" 3. ", suggestions)).toBe("Svelte");
    expect(resolveSuggestedAnswer("(1)", suggestions)).toBe("React");
  });

  it("keeps the user's own words, a number out of range, and a blank answer", () => {
    expect(resolveSuggestedAnswer("  Solid, please ", suggestions)).toBe("Solid, please");
    expect(resolveSuggestedAnswer("2 of them", suggestions)).toBe("2 of them");
    expect(resolveSuggestedAnswer("4", suggestions)).toBe("4");
    expect(resolveSuggestedAnswer("0", suggestions)).toBe("0");
    expect(resolveSuggestedAnswer("1", [])).toBe("1");
    expect(resolveSuggestedAnswer("   ", suggestions)).toBe("");
  });
});

describe("SpecQuestionsSchema", () => {
  it("allows at most four suggestions per question", () => {
    const question = (n: number) => ({ question: "Which?", suggestions: Array.from({ length: n }, (_, i) => `${i}`) });
    expect(SpecQuestionsSchema.safeParse({ questions: [question(4)] }).success).toBe(true);
    expect(SpecQuestionsSchema.safeParse({ questions: [question(5)] }).success).toBe(false);
    expect(SpecQuestionsSchema.safeParse({ questions: ["Which?"] }).success).toBe(false);
  });
});

describe("SpecDiagramSchema", () => {
  const diagram = (kind: string, mermaid: string) => ({ kind, title: "T", caption: "C", mermaid });

  it("accepts the Mermaid types that fit each kind, after comments", () => {
    expect(SpecDiagramSchema.safeParse(diagram("architecture", "%% parts\ngraph TD\n a-->b")).success).toBe(true);
    expect(SpecDiagramSchema.safeParse(diagram("activity", "flowchart TD\n a-->b")).success).toBe(true);
    expect(SpecDiagramSchema.safeParse(diagram("state", "stateDiagram-v2\n [*] --> A")).success).toBe(true);
    expect(SpecDiagramSchema.safeParse(diagram("class", "classDiagram\n class A")).success).toBe(true);
  });

  it("rejects a mismatched type or fenced source, saying why", () => {
    const wrong = SpecDiagramSchema.safeParse(diagram("sequence", "flowchart TD\n a-->b"));
    expect(wrong.error?.issues[0]?.message).toBe(
      'A sequence diagram must start with "sequenceDiagram", not "flowchart".',
    );
    expect(SpecDiagramSchema.safeParse(diagram("architecture", "```mermaid\nflowchart TD\n```")).success).toBe(false);
  });
});

describe("answersNote", () => {
  it("confirms each answer, names the questions left to the planner, and says the HLD is being written", () => {
    const note = answersNote([
      { question: "Which stack?", answer: "Next.js with Socket.IO on one Node server" },
      { question: "Which font?", answer: "(no answer: use your judgement and record it as an assumption)" },
      { question: "Moderation?", answer: `Length limits only. ${"More detail. ".repeat(30)}` },
    ]);
    expect(note).toMatch(
      /^Got it, going with:\n- Next\.js with Socket\.IO on one Node server\n- Length limits only\. More/,
    );
    expect(note).toMatch(/…\n\nYou left this to me, so I'll decide and note it as an assumption:\n- Which font\?\n\n/);
    expect(note).toMatch(/Writing the HLD now: the design, the tech stack, the risks and the checks it will run\.$/);
  });
});

describe("hldNote", () => {
  it("says what the HLD decided: its title, its stack and its main decisions with why", () => {
    expect(hldNote(specDraftFixture() as unknown as SpecDraft)).toBe(
      "The HLD is ready: **Word counter**. It builds on Node.js.\n\nThe main decisions:\n- No dependencies: the task is small.",
    );
    const change = { ...(specDraftFixture() as unknown as SpecDraft), existingStack: "TypeScript with Vitest." };
    expect(hldNote(change)).toMatch(/^The HLD is ready: \*\*Word counter\*\*\. New in the tech stack: Node\.js\.\n/);
  });
});

describe("missingDiagrams", () => {
  const base = specDraftFixture() as unknown as SpecDraft;

  it("is undefined for an HLD with an architecture diagram and no code", () => {
    expect(missingDiagrams(base, false)).toBeUndefined();
  });

  it("asks for the architecture diagram", () => {
    expect(missingDiagrams({ ...base, diagrams: [] }, false)).toBe(
      "The HLD needs an architecture diagram of the components and how they connect.",
    );
  });

  it("doesn't miss the diagram when work in an existing project leaves its architecture as it is", () => {
    expect(missingDiagrams({ ...base, diagrams: [] }, true)).toBeUndefined();
    expect(missingDiagrams({ ...base, description: "Change src/count.ts." }, true)).toMatch(/names code or files/);
  });

  it("flags code and file names in the prose, but not product names", () => {
    expect(missingDiagrams({ ...base, description: "Add `countWords` to src/count.ts." }, false)).toMatch(
      /names code or files/,
    );
    expect(missingDiagrams({ ...base, functionalRequirements: ["Read settings from config.json."] }, false)).toMatch(
      /names code or files/,
    );
    expect(missingDiagrams({ ...base, background: "Built on Node.js and Next.js." }, false)).toBeUndefined();
  });
});

describe("SpecDraftSchema", () => {
  const base = specDraftFixture() as unknown as SpecDraft;

  it("keeps flow diagrams out of the HLD", () => {
    const sequence = { kind: "sequence", title: "Use", caption: "A run.", mermaid: "sequenceDiagram\n  A->>B: hi" };
    const result = SpecDraftSchema.safeParse({ ...base, diagrams: [...base.diagrams, sequence] });
    expect(result.error?.issues[0]?.message).toMatch(/flows belong to the Low Level Design/);
  });
});

describe("renderSpec", () => {
  it("says in a sentence that an existing project's tech stack doesn't change", () => {
    const draft = SpecDraftSchema.parse({ ...specDraftFixture(), existingStack: "TypeScript.", techStack: [] });
    expect(renderSpec(draft, "r")).toContain(
      "## Suggested tech stack\n\n**Already in the project, unchanged:** TypeScript.\n\n" +
        "This work adds nothing to it.\n\n## Requirements",
    );
  });

  it("renders the design direction after the requirements, and leaves it out when empty", () => {
    const draft = SpecDraftSchema.parse({ ...specDraftFixture(), designDirection: "  Ink on paper.  " });
    const text = renderSpec(draft, "r");
    expect(text).toContain(
      "### Functional requirements\n\n- Words are runs of characters between whitespace.\n- A missing file is an error.\n\n## Design direction\n\nInk on paper.\n\n## Architecture",
    );
    expect(renderSpec({ ...draft, designDirection: "" }, "r")).not.toContain("## Design direction");
  });

  it("lists the preview the design review opens under the checks", () => {
    const draft = SpecDraftSchema.parse({
      ...specDraftFixture({ build: ["npm", "run", "build"] }),
      checks: {
        build: ["npm", "run", "build"],
        preview: { command: ["npx", "vite", "--port", "{port}"], url: "http://localhost:{port}/" },
      },
    });
    expect(renderSpec(draft, "r")).toContain(
      "- test: not set\n- preview (screenshotted for the design review): `npx vite --port {port}`, then `http://localhost:{port}/`",
    );
  });

  it("lists the command that draws a program's screens under the checks", () => {
    const draft = SpecDraftSchema.parse({
      ...specDraftFixture({}),
      checks: { pictures: ["cargo", "run", "--example", "pictures"] },
    });
    expect(renderSpec(draft, "r")).toMatch(/- pictures \(.*\): `cargo run --example pictures`/);
  });

  it("renders every section, quoting the request and showing unset checks", () => {
    const value: SpecDraft = {
      title: "T",
      views: [],
      description: "D",
      background: "B",
      existingStack: "",
      techStack: [{ area: "Runtime", choice: "Node.js", reason: "It is there." }],
      userRequirements: ["U"],
      functionalRequirements: ["F1", "F2"],
      designDirection: "",
      designSystem: null,
      mocks: [],
      diagrams: [
        { kind: "architecture", title: "Parts", caption: "How they connect.", mermaid: "flowchart LR\n  a --> b" },
      ],
      risks: [{ risk: "R", mitigation: "M" }],
      assumptions: [],
      outOfScope: ["X"],
      decisions: [{ decision: "A", reason: "B" }],
      checks: { test: ["npm", "test"] },
      skills: [],
    };
    expect(renderSpec(value, "line one\nline two")).toBe(
      `${[
        "# T",
        "_High Level Design (HLD)_",
        "> **Request**\n>\n> line one\n> line two",
        "## Description\n\nD",
        "## Background\n\nB",
        "## Suggested tech stack\n\n| Area | Choice | Why |\n| --- | --- | --- |\n| Runtime | Node.js | It is there. |",
        "## Requirements\n\n### User requirements\n\n- U\n\n### Functional requirements\n\n- F1\n- F2",
        "## Architecture",
        "### Figure 1: Parts\n\n```mermaid\nflowchart LR\n  a --> b\n```\n\n_Architecture._ How they connect.",
        "## Risks\n\n- **R** M",
        "## Assumptions\n\n_None._",
        "## Out of scope\n\n- X",
        "## Checks\n\nThese run in a temporary copy of the project to check that every chunk builds. Change them in LarkCode's settings (`checks` in `config.json`).\n\n- setup: not set\n- build: not set\n- test: `npm test`",
        "## Decisions log\n\n- **A**: B",
      ].join("\n\n")}\n`,
    );
  });
});
