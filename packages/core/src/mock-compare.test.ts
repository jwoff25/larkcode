import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  captureMocks,
  type MockCapture,
  mockDifferences,
  mockShownBy,
  withMockHead,
  withoutApproved,
} from "./mock-compare.js";
import {
  DESKTOP_VIEWPORT,
  MOBILE_VIEWPORT,
  type PageAudit,
  type PageCapture,
  type PageRenderer,
  TABLET_VIEWPORT,
  type TextStyle,
} from "./page-audit.js";
import { textStyle } from "./test-fixtures.js";

const audit = (changes: Partial<PageAudit>): PageAudit => ({
  width: 1280,
  scrollWidth: 1280,
  textLength: 10,
  mediaCount: 0,
  lowContrast: [],
  smallTargets: [],
  imagesWithoutAlt: 0,
  colors: {},
  fonts: {},
  fontSizes: {},
  radii: {},
  spacings: {},
  texts: [],
  ...changes,
});
const capture = (changes: Partial<PageAudit>, viewport = DESKTOP_VIEWPORT): PageCapture => ({
  viewport,
  screenshot: { mediaType: "image/png", data: "" },
  audit: audit(changes),
  consoleErrors: [],
});
const rendered = (screen: string, changes: Partial<PageAudit>, viewport = DESKTOP_VIEWPORT): MockCapture => ({
  mock: { screen, views: [viewport.name], html: "" },
  capture: capture(changes, viewport),
  audit: audit(changes),
});
const differencesOf = (page: TextStyle[], mock: TextStyle[]) =>
  mockDifferences(capture({ texts: page }), rendered("Lobby", { texts: mock })).join("\n");
const box = textStyle().box;

describe("mockDifferences", () => {
  it("says nothing about a page that matches, and ignores parts not built yet and real data", () => {
    const built = [textStyle(), textStyle({ text: "Real motion", size: 99 })];
    expect(differencesOf(built, [textStyle(), textStyle({ text: "Sample motion" })])).toBe("");
  });

  it("gives each differing property's value and the mock's", () => {
    const text = differencesOf(
      [textStyle({ size: 14, weight: 500, background: "#c0392b", box: box && { ...box, padding: [8, 16, 8, 16] } })],
      [textStyle()],
    );
    expect(text).toContain("approved mock “Lobby” at the desktop width (1280px)");
    expect(text).toContain(
      '"Join" (button.join): font size is 14px, should be 16px; font weight is 500, should be 600; background is ' +
        "#c0392b, should be #b5432a; padding is 8 16 8 16 px, should be 12 20 12 20 px (top right bottom left)",
    );
  });

  it("accepts Next.js's font names, any radius that makes a pill, and colours a person can't tell apart", () => {
    const pill = (radius: number) => box && { ...box, radius, isRound: true };
    const page = textStyle({ family: "__Inter_a1b2c3", color: "#fefefe", box: pill(24) });
    expect(differencesOf([page], [textStyle({ box: pill(999) })])).toBe("");
  });

  it("skips a text shown in two styles, since it can't tell which is which", () => {
    expect(differencesOf([textStyle({ size: 14 })], [textStyle(), textStyle({ size: 20 })])).toBe("");
  });

  describe("with the page before the chunk", () => {
    const mocks = rendered("Lobby", {
      texts: [textStyle(), textStyle({ text: "Leave" }), textStyle({ text: "Mute" })],
    });
    const purple = { background: "#7c3aed" };
    const before = capture({ texts: [textStyle(purple)] });

    it("leaves out what already differed, and new elements that follow it", () => {
      const page = capture({ texts: [textStyle(purple), textStyle({ text: "Leave", ...purple })] });
      expect(mockDifferences(page, mocks)).toHaveLength(1);
      expect(mockDifferences(page, mocks, { before })).toEqual([]);
    });

    it("still reports what the chunk got wrong itself", () => {
      const page = capture({ texts: [textStyle({ ...purple, size: 12 }), textStyle({ text: "Mute", weight: 400 })] });
      const [text] = mockDifferences(page, mocks, { before });
      expect(text).toContain('"Join" (button.join): font size is 12px, should be 16px\n');
      expect(text).toContain('"Mute" (button.join): font weight is 400, should be 600');
      expect(text).not.toContain("#7c3aed");
    });
  });

  describe("in a task that restyles an existing page", () => {
    const mocks = rendered("Lobby", { texts: [textStyle(), textStyle({ text: "Leave" })] });
    const old = { background: "#7c3aed", size: 12 };
    const start = capture({ texts: [textStyle(old), textStyle({ text: "Leave", ...old })] });

    it("reports old styles left on the elements the chunk restyled, not on the ones it left alone", () => {
      const page = capture({ texts: [textStyle({ size: 12 }), textStyle({ text: "Leave", ...old })] });
      const [text] = mockDifferences(page, mocks, { before: start, start });
      expect(text).toContain('"Join" (button.join): font size is 12px, should be 16px');
      expect(text).not.toContain("Leave");
    });
  });

  it("leaves the elements a later chunk styles for that chunk", () => {
    const page = capture({ texts: [textStyle({ size: 12 }), textStyle({ text: "Leave", size: 12 })] });
    const mocks = rendered("Lobby", { texts: [textStyle(), textStyle({ text: "Leave" })] });
    const [text] = mockDifferences(page, mocks, { isForLater: (shown) => shown === "Leave" });
    expect(text).toContain('"Join" (button.join)');
    expect(text).not.toContain("Leave");
  });

  it("says nothing without a mock", () => {
    expect(mockDifferences(capture({ texts: [textStyle()] }), undefined)).toEqual([]);
  });
});

describe("mockShownBy", () => {
  const texts = (...names: string[]) => names.map((text) => textStyle({ text }));

  it("picks the mock of the same width that shares the most texts", () => {
    const lobby = rendered("Lobby", { texts: texts("Home", "Join", "Live", "Rooms") });
    const editor = rendered("Editor", { texts: texts("Home", "Join", "Live", "Save", "Undo") });
    const phone = rendered("Phone", { texts: texts("Home", "Join", "Live", "Save", "Undo") }, MOBILE_VIEWPORT);
    const page = capture({ texts: texts("home", "Join", "Live", "Save") });
    expect(mockShownBy(page, [lobby, editor, phone])).toBe(editor);
  });

  it("picks none when too little is shared to be sure", () => {
    expect(
      mockShownBy(capture({ texts: texts("Home") }), [rendered("Lobby", { texts: texts("Home") })]),
    ).toBeUndefined();
  });
});

describe("withoutApproved", () => {
  it("drops the colours, fonts, sizes and contrast the approved mocks have too", () => {
    const faint = { element: "p", text: "a", color: "#999999", background: "#ffffff", ratio: 2.8, needed: 4.5 };
    const mocks = [
      rendered("Lobby", {
        colors: { "#b5432a": 1 },
        fonts: { Fraunces: 1 },
        fontSizes: { "15": 1 },
        lowContrast: [faint],
      }),
    ];
    const page = audit({
      colors: { "#b5432a": 2, "#00ff00": 1 },
      fonts: { __Fraunces_a1b2c3: 1, Arial: 1 },
      fontSizes: { "15": 2, "19": 1 },
      lowContrast: [faint, { ...faint, color: "#aaaaaa" }],
    });
    expect(
      withoutApproved(
        page,
        mocks.map((m) => m.capture),
      ),
    ).toMatchObject({
      colors: { "#00ff00": 1 },
      fonts: { Arial: 1 },
      fontSizes: { "19": 1 },
      lowContrast: [{ color: "#aaaaaa" }],
    });
    expect(withoutApproved(page, [])).toBe(page);
  });
});

describe("captureMocks", () => {
  it("renders the mocks of the widths asked for, from files that load nothing", async () => {
    const pages: string[] = [];
    const renderer: PageRenderer = {
      capture: async (url, { viewports }) => {
        pages.push(await readFile(fileURLToPath(url), "utf8"));
        return viewports.map((viewport) => capture({}, viewport));
      },
    };
    const html = "<!doctype html><html><head><title>L</title></head><body>é</body></html>";
    const mocks = await captureMocks(
      renderer,
      [
        { screen: "Lobby", views: ["desktop"], html },
        { screen: "Phone", views: ["mobile"], html },
        { screen: "Board", views: ["terminal"], html },
      ],
      { viewports: [DESKTOP_VIEWPORT] },
    );
    expect(mocks.map((m) => m.mock.screen)).toEqual(["Lobby"]);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatch(/^<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/);
  });

  it("renders a mock once for each view it is laid out for", async () => {
    const renderer: PageRenderer = {
      capture: async (_url, { viewports }) => viewports.map((viewport) => capture({}, viewport)),
    };
    const mocks = await captureMocks(renderer, [{ screen: "Lobby", views: ["desktop", "mobile"], html: "<p>x</p>" }], {
      viewports: [DESKTOP_VIEWPORT, TABLET_VIEWPORT, MOBILE_VIEWPORT],
    });
    expect(mocks.map((m) => m.capture.viewport.name)).toEqual(["desktop", "mobile"]);
  });

  it("puts its rules before anything in the mock, which could otherwise hide them in a comment", () => {
    for (const html of ["<!DOCTYPE html><p>x</p>", "<!-- <head> --><html><head></head></html>", "<p>x</p>"]) {
      expect(withMockHead(html)).toMatch(
        /^<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/,
      );
      expect(withMockHead(html).endsWith(html)).toBe(true);
    }
  });
});
