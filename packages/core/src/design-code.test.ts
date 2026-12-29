import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fitDesignCode, mocksOf, renderDesignCode, splitDesignCode } from "./design-code.js";
import { type RolePrompt, runRole } from "./roles.js";
import { renderMocks, type ScreenMock } from "./screen-mocks.js";

const mock = (screen: string, html = `<h1>${screen}</h1>`): ScreenMock => ({
  screen,
  html,
  views: ["desktop"],
  caption: `The ${screen}.`,
});
const specWith = (...mocks: ScreenMock[]) => `# T\n\n## Design direction\n\n${renderMocks(mocks)}\n\n## Architecture\n`;
const chunk = { title: "Add the page", intent: "Shows it." };

describe("mocksOf", () => {
  it("reads back what renderMocks wrote, in every view", () => {
    const spec = specWith(
      { ...mock("Lobby"), views: ["desktop", "mobile"] },
      { ...mock("Board", "<pre>┌┐\n\n└┘</pre>"), views: ["terminal"] },
    );
    expect(mocksOf(spec)).toEqual([
      { screen: "Lobby", views: ["desktop", "mobile"], html: "<h1>Lobby</h1>" },
      { screen: "Board", views: ["terminal"], html: "<pre>┌┐\n\n└┘</pre>" },
    ]);
  });

  it("reads a spec saved with Windows line endings, and a mock without its heading", () => {
    expect(mocksOf(specWith(mock("Lobby")).replaceAll("\n", "\r\n"))).toEqual([
      { screen: "Lobby", views: ["desktop"], html: "<h1>Lobby</h1>" },
    ]);
    expect(mocksOf("```mock watch\n<p>x</p>\n```")).toEqual([{ screen: "", views: ["desktop"], html: "<p>x</p>" }]);
  });

  it("finds none in a spec without mocks", () => {
    expect(mocksOf("# T\n\n```html\n<p>x</p>\n```\n")).toEqual([]);
  });
});

describe("splitDesignCode", () => {
  it("moves the mocks' code out of the spec in its order, and says which ones the chunk needs", () => {
    const { spec, designCode, neededMocks } = splitDesignCode(specWith(mock("Lobby"), mock("Editor"), mock("Board")), {
      ...chunk,
      intent: "Builds the header of Mock 3.",
    });
    expect(spec).not.toContain("<h1>");
    expect(spec).toContain("### Mock: Lobby\n\n_(See the design code.)_");
    expect(spec).toContain("## Architecture");
    expect(mocksOf(designCode).map((m) => m.screen)).toEqual(["Lobby", "Editor", "Board"]);
    expect(neededMocks).toEqual([3]);
  });

  it.each([
    ["Carries over the header of Mocks 1–3.", [1, 2, 3]],
    ["Uses mocks 1, 2 and 4.", [1, 2, 4]],
    ["Uses Mock 1 to Mock 2.", [1, 2]],
    ["Builds the editor.", [2]],
    ["Uses Mock 2, 340 px wide.", [2]],
  ])("reads which mocks “%s” needs", (intent, needed) => {
    const spec = specWith(mock("Lobby"), mock("Editor"), mock("Board"), mock("Result"));
    expect(splitDesignCode(spec, { ...chunk, intent }).neededMocks).toEqual(needed);
  });

  it("leaves a spec without mocks as it is, with no design code to show", () => {
    expect(splitDesignCode("# T\n", chunk)).toEqual({ spec: "# T\n", designCode: "" });
    expect(renderDesignCode("")).toEqual([]);
  });
});

describe("fitDesignCode", () => {
  const { designCode } = splitDesignCode(specWith(mock("Lobby"), mock("Editor", "x".repeat(9_000))), chunk);

  it("drops only mocks the chunk doesn't need, and tells the model which", () => {
    const fitted = fitDesignCode(designCode, 500, [1]);
    expect(mocksOf(fitted.designCode).map((m) => m.screen)).toEqual(["Lobby"]);
    expect(fitted.dropped).toEqual(["Editor"]);
    expect(fitted.designCode).toContain("doesn't build them: Editor");
  });

  it("keeps a mock the chunk needs however long, and every mock when the chunk names none", () => {
    expect(mocksOf(fitDesignCode(designCode, 0, [2]).designCode).map((m) => m.screen)).toEqual(["Editor"]);
    expect(fitDesignCode(designCode, 0)).toEqual({ designCode, dropped: [] });
  });
});

describe("runRole with design code", () => {
  type Input = { spec: string; designCode: string; neededMocks?: readonly number[] };
  const prompt: RolePrompt<Input, { ok: boolean }> = {
    role: "chunker",
    name: "test",
    system: "Do it.",
    schema: z.object({ ok: z.boolean() }),
    render: ({ spec, designCode }) => [{ role: "user", content: `${spec}\n${designCode}` }],
  };

  it("summarizes the spec but sends the design code word for word", async () => {
    const { designCode } = splitDesignCode(specWith(mock("Lobby", `<p>${"file ".repeat(2_800)}</p>`)), chunk);
    const { provider, requests } = scriptedProvider([JSON.stringify({ summary: "Short." }), '{"ok":true}'], {
      maxContext: 16_000,
    });

    await runRole(provider, prompt, { spec: "word ".repeat(6_400), designCode });

    expect(requests.at(-1)?.messages[0]?.content).toContain("Short.");
    expect(requests.at(-1)?.messages[0]?.content).toContain(designCode);
  });

  it("leaves out a mock the chunk doesn't build when the window still has no room", async () => {
    const { designCode } = splitDesignCode(
      specWith(mock("Lobby"), mock("Editor", `<p>${"row ".repeat(15_000)}</p>`)),
      chunk,
    );
    const { provider, requests } = scriptedProvider(['{"ok":true}'], { maxContext: 16_000 });

    await runRole(provider, prompt, { spec: "Small.", designCode, neededMocks: [1] });

    const sent = requests[0]?.messages[0]?.content ?? "";
    expect(mocksOf(sent).map((m) => m.screen)).toEqual(["Lobby"]);
  });

  it("sends the mocks the chunk builds even when the prompt is then too long", async () => {
    const { designCode } = splitDesignCode(specWith(mock("Editor", `<p>${"row ".repeat(15_000)}</p>`)), chunk);
    const { provider, requests } = scriptedProvider(['{"ok":true}'], { maxContext: 16_000 });

    await runRole(provider, prompt, { spec: "Small.", designCode, neededMocks: [1] });

    expect(requests[0]?.messages[0]?.content).toContain(designCode);
  });

  it("keeps the mocks word for word in a summarized spec, for the roles that follow them", async () => {
    const spec = `${specWith(mock("Lobby", `<p>${"row ".repeat(5_000)}</p>`))}\n${"word ".repeat(6_000)}`;
    const summary = JSON.stringify({ summary: "Short." });
    const planner = scriptedProvider([summary, '{"ok":true}'], { maxContext: 16_000 });
    // With the mock, the text takes two requests to summarize.
    const explainer = scriptedProvider([summary, summary, '{"ok":true}'], { maxContext: 16_000 });

    await runRole(planner.provider, { ...prompt, role: "planner" }, { spec, designCode: "" });
    await runRole(explainer.provider, { ...prompt, role: "explainer" }, { spec: `${spec}!`, designCode: "" });

    expect(mocksOf(planner.requests.at(-1)?.messages[0]?.content ?? "")).toHaveLength(1);
    expect(mocksOf(explainer.requests.at(-1)?.messages[0]?.content ?? "")).toHaveLength(0);
  });
});
