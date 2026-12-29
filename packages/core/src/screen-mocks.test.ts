import { describe, expect, it } from "vitest";
import {
  MAX_MOCK_HTML,
  mockProblems,
  renderMocks,
  renderViews,
  type ScreenMock,
  ScreenMockSchema,
  viewsOf,
} from "./screen-mocks.js";
import { renderSpec, SpecDraftSchema } from "./spec.js";
import { specDraftFixture } from "./test-utils.js";

const page =
  "<html><head><style>body{background:#0E3B43;color:#F4EFE6}</style></head><body><h1>Tides</h1></body></html>";
const mock: ScreenMock = {
  screen: "Today's tides",
  caption: "The next high and low water.",
  views: ["desktop"],
  html: page,
};

describe("ScreenMockSchema", () => {
  it("accepts a page for one or more views, and refuses one for none or that is too long", () => {
    expect(ScreenMockSchema.parse({ ...mock, views: ["desktop", "tablet"] }).views).toEqual(["desktop", "tablet"]);
    expect(ScreenMockSchema.safeParse({ ...mock, views: [] }).success).toBe(false);
    expect(ScreenMockSchema.safeParse({ ...mock, html: "x".repeat(MAX_MOCK_HTML + 1) }).success).toBe(false);
  });

  it("defaults an HLD's mocks to none", () => {
    expect(SpecDraftSchema.parse(specDraftFixture()).mocks).toEqual([]);
  });
});

describe("mockProblems", () => {
  it("asks for mocks when the HLD has a design direction, and is quiet without one", () => {
    expect(mockProblems({ designDirection: "Calm.", views: [], mocks: [] })).toMatch(/no mocks/);
    expect(mockProblems({ designDirection: "", views: [], mocks: [] })).toBeUndefined();
    expect(mockProblems({ designDirection: "Calm.", views: [], mocks: [mock] })).toBeUndefined();
  });

  it("asks for every view the product supports, each laid out for its size", () => {
    const views = ["desktop", "mobile"] as const;
    const phone = `<style>@media (max-width: 700px) { h1 { font-size: 24px } }</style>${page}`;
    const both = { ...mock, screen: "Spot", views: [...views], html: phone };
    const problem = mockProblems({ designDirection: "Calm.", views, mocks: [mock, both] });
    expect(problem).toBe("The mocks of “Today's tides” leave out the mobile view: lay each mock out for every view.");
    expect(mockProblems({ designDirection: "Calm.", views, mocks: [both] })).toBeUndefined();
    expect(mockProblems({ designDirection: "Calm.", views, mocks: [{ ...both, html: page }] })).toMatch(
      /“Spot” have the same layout in every view/,
    );
  });

  it("names the mocks that run scripts or load outside files", () => {
    const scripted = { ...mock, screen: "Map", html: `${page}<script>alert(1)</script>` };
    const handler = { ...mock, screen: "List", html: '<button onclick="go()">Go</button>' };
    const font = { ...mock, screen: "Settings", html: "<style>@import url(https://fonts.example/x.css)</style>" };
    const image = { ...mock, screen: "Profile", html: '<img src="https://example.com/a.png">' };
    const problem = mockProblems({
      designDirection: "Calm.",
      views: [],
      mocks: [mock, scripted, handler, font, image],
    });
    expect(problem).toContain("“Map” and “List” have scripts");
    expect(problem).toContain("“Settings” and “Profile” load outside files");
    expect(problem).not.toContain("Today's tides");
  });

  it("allows inline SVG and data written into the page", () => {
    const svg = { ...mock, html: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>' };
    expect(mockProblems({ designDirection: "Calm.", views: [], mocks: [svg] })).toBeUndefined();
  });
});

describe("terminal mocks", () => {
  const terminal: ScreenMock = { ...mock, views: ["terminal"], html: "<pre>┌──┐\n└──┘</pre>" };

  it("are labelled as terminal mocks", () => {
    expect(renderMocks([terminal])).toContain("```mock terminal\n<pre>┌──┐\n└──┘</pre>\n```\n\n_Terminal mock._");
  });

  it("must keep their characters in a pre element", () => {
    expect(mockProblems({ designDirection: "Amber.", views: [], mocks: [terminal] })).toBeUndefined();
    expect(
      mockProblems({ designDirection: "Amber.", views: [], mocks: [{ ...terminal, html: "<div>┌──┐</div>" }] }),
    ).toContain("need their characters in a pre element");
  });
});

describe("renderMocks", () => {
  it("numbers each mock in a mock fence with its views and caption", () => {
    const text = renderMocks([
      mock,
      { ...mock, screen: "Spot", views: ["desktop", "tablet", "mobile"], caption: "One beach." },
    ]);
    expect(text).toBe(
      `### Mock 1: Today's tides\n\n\`\`\`mock desktop\n${page}\n\`\`\`\n\n_Desktop mock._ The next high and low water.` +
        `\n\n### Mock 2: Spot\n\n\`\`\`mock desktop tablet mobile\n${page}\n\`\`\`\n\n_Desktop, tablet and mobile mock._ One beach.`,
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

describe("viewsOf", () => {
  it("reads back the views the HLD lists, also after the user changed them", () => {
    const line = renderViews(["desktop", "tablet"]);
    expect(viewsOf(`# T\n\n${line}\n`)).toEqual(["desktop", "tablet"]);
    expect(viewsOf("**Views:** Mobile and desktop")).toEqual(["desktop", "mobile"]);
    expect(viewsOf("# T\n")).toEqual([]);
    expect(renderViews([])).toBe("");
  });
});
