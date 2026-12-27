import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fitDesignCode, mocksOf, renderDesignCode, splitDesignCode } from "./design-code.js";
import { type RolePrompt, runRole } from "./roles.js";
import { renderMocks, type ScreenMock } from "./screen-mocks.js";

const mock = (screen: string, html = `<h1>${screen}</h1>`): ScreenMock => ({
  screen,
  html,
  viewport: "desktop",
  caption: `The ${screen}.`,
});
const specWith = (...mocks: ScreenMock[]) => `# T\n\n## Design direction\n\n${renderMocks(mocks)}\n\n## Architecture\n`;
const chunk = { title: "Add the page", intent: "Shows it." };

describe("mocksOf", () => {
  it("reads back what renderMocks wrote, in every viewport", () => {
    const spec = specWith(mock("Lobby"), { ...mock("Board", "<pre>┌┐\n\n└┘</pre>"), viewport: "terminal" });
    expect(mocksOf(spec)).toEqual([
      { screen: "Lobby", viewport: "desktop", html: "<h1>Lobby</h1>" },
      { screen: "Board", viewport: "terminal", html: "<pre>┌┐\n\n└┘</pre>" },
    ]);
  });

  it("reads a spec saved with Windows line endings, and a mock without its heading", () => {
    expect(mocksOf(specWith(mock("Lobby")).replaceAll("\n", "\r\n"))).toEqual([
      { screen: "Lobby", viewport: "desktop", html: "<h1>Lobby</h1>" },
    ]);
    expect(mocksOf("```mock tablet\n<p>x</p>\n```")).toEqual([{ screen: "", viewport: "desktop", html: "<p>x</p>" }]);
  });

  it("finds none in a spec without mocks", () => {
    expect(mocksOf("# T\n\n```html\n<p>x</p>\n```\n")).toEqual([]);
  });
});

describe("splitDesignCode", () => {
  it("moves the mocks' code out of the spec, the ones the chunk names first", () => {
    const { spec, designCode } = splitDesignCode(specWith(mock("Lobby"), mock("Editor"), mock("Board")), {
      ...chunk,
      intent: "Builds the header of Mock 3.",
    });
    expect(spec).not.toContain("<h1>");
    expect(spec).toContain("### Mock: Lobby\n\n_(See the design code.)_");
    expect(spec).toContain("## Architecture");
    expect(mocksOf(designCode).map((m) => m.screen)).toEqual(["Board", "Lobby", "Editor"]);
  });

  it("leaves a spec without mocks as it is, with no design code to show", () => {
    expect(splitDesignCode("# T\n", chunk)).toEqual({ spec: "# T\n", designCode: "" });
    expect(renderDesignCode("")).toEqual([]);
  });
});

describe("fitDesignCode", () => {
  it("keeps whole mocks from the first and names what it drops", () => {
    const { designCode } = splitDesignCode(specWith(mock("Lobby"), mock("Editor", "x".repeat(9_000))), chunk);
    const fitted = fitDesignCode(designCode, 500);
    expect(mocksOf(fitted.designCode).map((m) => m.screen)).toEqual(["Lobby"]);
    expect(fitted.dropped).toEqual(["Editor"]);
  });
});

describe("runRole with design code", () => {
  const prompt: RolePrompt<{ spec: string; designCode: string }, { ok: boolean }> = {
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

  it("leaves out whole mocks when the window still has no room", async () => {
    const { designCode } = splitDesignCode(
      specWith(mock("Lobby"), mock("Editor", `<p>${"row ".repeat(15_000)}</p>`)),
      chunk,
    );
    const { provider, requests } = scriptedProvider(['{"ok":true}'], { maxContext: 16_000 });

    await runRole(provider, prompt, { spec: "Small.", designCode });

    const sent = requests[0]?.messages[0]?.content ?? "";
    expect(mocksOf(sent).map((m) => m.screen)).toEqual(["Lobby"]);
  });
});
