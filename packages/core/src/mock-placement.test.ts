import { describe, expect, it } from "vitest";
import type { MockCapture } from "./mock-compare.js";
import { placementDifferences } from "./mock-placement.js";
import { DESKTOP_VIEWPORT, type PageAudit, type PageCapture, type Place } from "./page-audit.js";

const audit = (places: Place[]): PageAudit => ({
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
  places,
});
const capture = (places: Place[]): PageCapture => ({
  viewport: DESKTOP_VIEWPORT,
  screenshot: { mediaType: "image/png", data: "" },
  audit: audit(places),
  consoleErrors: [],
});
const mock = (places: Place[]): MockCapture => ({
  mock: { screen: "Lobby", viewport: "desktop", html: "" },
  capture: capture(places),
  audit: audit(places),
});

const place = (label: string, y: number, changes: Partial<Place> = {}): Place => ({
  key: `text|${label}`,
  label,
  x: 100,
  y,
  width: 80,
  height: 20,
  isSized: false,
  ...changes,
});
const shape = (y: number, changes: Partial<Place> = {}) =>
  place("", y, { key: "path|M0 0", isSized: true, ...changes });
const TITLE = place("Title", 10);
const NAMES = ["One", "Two", "Three", "Four"].map((label, i) => place(label, 50 + i * 30));

const differences = (page: Place[], wanted: Place[], earlier: Parameters<typeof placementDifferences>[2] = {}) =>
  placementDifferences(capture(page), mock(wanted), earlier);

describe("placementDifferences", () => {
  it("says nothing about a page that matches, is off by a few pixels, or has parts not built yet", () => {
    expect(differences([TITLE, place("Real topic", 300)], [place("Title", 20), place("Sample topic", 90)])).toEqual([]);
    expect(placementDifferences(capture([TITLE]), undefined)).toEqual([]);
  });

  it("reports what moved together once, with where it is and should be", () => {
    const [text = "", ...more] = differences(
      [TITLE, ...NAMES, place("Podium", 478), shape(500)],
      [TITLE, ...NAMES, place("Podium", 400), shape(422)],
    );
    expect(more).toEqual([]);
    expect(text).toContain("approved mock “Lobby” has them at the desktop width (1280px)");
    expect(text).toContain(
      '"Podium", 1 drawn shape: 78px too low (the topmost is 80x20 at 100, 478, should be 80x20 at 100, 400)',
    );
    expect(text).not.toContain("Title");
  });

  it("reports a wrong size, but not of a text, whose size its font decides", () => {
    const field = (width: number) => place("Topic", 90, { x: 640 - width / 2, width, isSized: true });
    expect(differences([field(448)], [field(700)])[0]).toContain('"Topic": 252px too narrow');
    expect(differences([place("Hi", 0, { x: 0, width: 120 })], [place("Hi", 0, { x: 20 })])).toEqual([]);
  });

  it("pairs repeated things from left to right, and leaves them out when their number differs", () => {
    const lamps = (y: number) => [shape(y, { x: 900 }), shape(y, { x: 20 })];
    expect(differences(lamps(10), lamps(10).reverse())).toEqual([]);
    expect(differences([...lamps(200), shape(5)], lamps(10))).toEqual([]);
  });

  it("ignores a page that is shifted as a whole", () => {
    const lower = NAMES.map((name) => ({ ...name, y: name.y + 60 }));
    expect(differences(lower, NAMES)).toEqual([]);
  });

  it("leaves alone what was already there before the chunk, and what a later chunk moves", () => {
    const page = [TITLE, ...NAMES, place("Podium", 478)];
    const wanted = [TITLE, ...NAMES, place("Podium", 400)];
    expect(differences(page, wanted, { before: capture(page) })).toEqual([]);
    expect(differences(page, wanted, { isForLater: (text) => text === "Podium" })).toEqual([]);
  });
});
