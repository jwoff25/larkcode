import { describe, expect, it } from "vitest";
import { MAX_MOCK_HTML, mockProblems, renderMocks, type ScreenMock, ScreenMockSchema } from "./screen-mocks.js";
import { renderSpec, SpecDraftSchema } from "./spec.js";
import { specDraftFixture } from "./test-utils.js";

const page =
  "<html><head><style>body{background:#0E3B43;color:#F4EFE6}</style></head><body><h1>Tides</h1></body></html>";
const mock: ScreenMock = {
  screen: "Today's tides",
  caption: "The next high and low water.",
  viewport: "desktop",
  html: page,
};

describe("ScreenMockSchema", () => {
  it("accepts a desktop or mobile page and refuses one that is too long", () => {
    expect(ScreenMockSchema.parse({ ...mock, viewport: "mobile" }).viewport).toBe("mobile");
    expect(ScreenMockSchema.safeParse({ ...mock, viewport: "tablet" }).success).toBe(false);
    expect(ScreenMockSchema.safeParse({ ...mock, html: "x".repeat(MAX_MOCK_HTML + 1) }).success).toBe(false);
  });

  it("defaults an HLD's mocks to none", () => {
    expect(SpecDraftSchema.parse(specDraftFixture()).mocks).toEqual([]);
  });
});

describe("mockProblems", () => {
  it("asks for mocks when the HLD has a design direction, and is quiet without one", () => {
    expect(mockProblems({ designDirection: "Calm.", mocks: [] })).toMatch(/no mocks/);
    expect(mockProblems({ designDirection: "", mocks: [] })).toBeUndefined();
    expect(mockProblems({ designDirection: "Calm.", mocks: [mock] })).toBeUndefined();
  });

  it("names the mocks that run scripts or load outside files", () => {
    const scripted = { ...mock, screen: "Map", html: `${page}<script>alert(1)</script>` };
    const handler = { ...mock, screen: "List", html: '<button onclick="go()">Go</button>' };
    const font = { ...mock, screen: "Settings", html: "<style>@import url(https://fonts.example/x.css)</style>" };
    const image = { ...mock, screen: "Profile", html: '<img src="https://example.com/a.png">' };
    const problem = mockProblems({ designDirection: "Calm.", mocks: [mock, scripted, handler, font, image] });
    expect(problem).toContain("“Map” and “List” have scripts");
    expect(problem).toContain("“Settings” and “Profile” load outside files");
    expect(problem).not.toContain("Today's tides");
  });

  it("allows inline SVG and data written into the page", () => {
    const svg = { ...mock, html: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>' };
    expect(mockProblems({ designDirection: "Calm.", mocks: [svg] })).toBeUndefined();
  });
});

describe("terminal mocks", () => {
  const terminal: ScreenMock = { ...mock, viewport: "terminal", html: "<pre>┌──┐\n└──┘</pre>" };

  it("are labelled as terminal mocks", () => {
    expect(renderMocks([terminal])).toContain("```mock terminal\n<pre>┌──┐\n└──┘</pre>\n```\n\n_Terminal mock._");
  });

  it("must keep their characters in a pre element", () => {
    expect(mockProblems({ designDirection: "Amber.", mocks: [terminal] })).toBeUndefined();
    expect(mockProblems({ designDirection: "Amber.", mocks: [{ ...terminal, html: "<div>┌──┐</div>" }] })).toContain(
      "need their characters in a pre element",
    );
  });
});

describe("renderMocks", () => {
  it("numbers each mock in a mock fence with its viewport and caption", () => {
    const text = renderMocks([mock, { ...mock, screen: "Spot", viewport: "mobile", caption: "One beach." }]);
    expect(text).toBe(
      `### Mock 1: Today's tides\n\n\`\`\`mock desktop\n${page}\n\`\`\`\n\n_Desktop mock._ The next high and low water.` +
        `\n\n### Mock 2: Spot\n\n\`\`\`mock mobile\n${page}\n\`\`\`\n\n_Mobile mock._ One beach.`,
    );
  });

  it("escapes backticks so the HTML can't close its fence", () => {
    expect(renderMocks([{ ...mock, html: "<p>```x```</p>" }])).toContain("<p>&#96;&#96;&#96;x&#96;&#96;&#96;</p>");
  });

  it("puts the mocks at the end of the HLD's design direction", () => {
    const draft = SpecDraftSchema.parse({ ...specDraftFixture(), designDirection: "Sea glass.", mocks: [mock] });
    expect(renderSpec(draft, "r")).toContain(
      "## Design direction\n\nSea glass.\n\n### Mock 1: Today's tides\n\n```mock desktop\n",
    );
    expect(renderSpec({ ...draft, designDirection: "", mocks: [] }, "r")).not.toContain("Mock 1");
  });
});
