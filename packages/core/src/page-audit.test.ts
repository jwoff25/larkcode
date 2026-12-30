import { DesignSystemSchema } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import {
  auditIssues,
  DESKTOP_VIEWPORT,
  END_SHORT_ANIMATIONS,
  isNearAny,
  MOBILE_VIEWPORT,
  measuredStyleText,
  PAGE_AUDIT_SCRIPT,
  type PageAudit,
  PageAuditSchema,
  type PageCapture,
} from "./page-audit.js";

const cleanAudit: PageAudit = {
  width: 390,
  scrollWidth: 390,
  textLength: 120,
  mediaCount: 0,
  lowContrast: [],
  smallTargets: [],
  imagesWithoutAlt: 0,
  colors: { "#ffffff": 10, "#1f2937": 8 },
  fonts: { Inter: 12 },
  fontSizes: { "16": 10, "28": 2 },
  radii: { "6": 3 },
  spacings: { "8": 10, "16": 6 },
  texts: [],
};

const system = DesignSystemSchema.parse({
  kit: "plain CSS",
  colors: [
    { name: "Paper", hex: "#ffffff", role: "background" },
    { name: "Ink", hex: "#1f2937", role: "text" },
    { name: "Lark", hex: "#b45309", role: "primary" },
  ],
  fonts: { heading: "Fraunces, serif", body: "Inter, sans-serif", mono: null },
  typeScale: [14, 16, 20, 28],
  spacing: [4, 8, 16, 24],
  radius: [6],
});

const capture = (audit: Partial<PageAudit>, extra: Partial<PageCapture> = {}): PageCapture => ({
  viewport: MOBILE_VIEWPORT,
  screenshot: { mediaType: "image/png", data: "" },
  audit: { ...cleanAudit, ...audit },
  consoleErrors: [],
  ...extra,
});

describe("PAGE_AUDIT_SCRIPT", () => {
  it("is one JavaScript expression a page can evaluate", () => {
    expect(() => new Function(`return ${PAGE_AUDIT_SCRIPT}`)).not.toThrow();
  });

  it("brings a dialog's opening to its end, and leaves countdowns and endless spinners running", () => {
    const finished: string[] = [];
    const animation = (name: string, endTime: number) => ({
      playState: "running",
      effect: { getComputedTiming: () => ({ endTime }) },
      finish: () => finished.push(name),
    });
    const animations = [animation("dialog", 250), animation("clock", 180_000), animation("spinner", Infinity)];

    new Function("document", END_SHORT_ANIMATIONS)({ getAnimations: () => animations });

    expect(finished).toEqual(["dialog"]);
    expect(PAGE_AUDIT_SCRIPT).toContain(END_SHORT_ANIMATIONS);
  });
});

describe("PageAuditSchema", () => {
  it("reads an audit with or without the places of the page's elements", () => {
    const place = { key: "text|join", label: "Join", x: 1, y: 2, width: 3, height: 4, isSized: false };
    expect(PageAuditSchema.parse(cleanAudit).places).toBeUndefined();
    expect(PageAuditSchema.parse({ ...cleanAudit, places: [place] }).places).toEqual([place]);
  });
});

describe("auditIssues", () => {
  it("finds nothing wrong with a page that keeps to the design system", () => {
    expect(auditIssues(capture({}), system)).toEqual([]);
  });

  it("reports pictures shown out of proportion", () => {
    const [issue] = auditIssues(capture({ stretched: [{ element: "svg.backdrop", times: 3.4 }] }), system);
    expect(issue).toMatch(
      /^Pictures are stretched out of proportion at the mobile width[\s\S]*svg\.backdrop: 3\.4 times/,
    );
  });

  it("reports texts hidden behind something else", () => {
    const covered = [{ element: "p.label", text: "For", by: "div.set::after" }];
    const [issue] = auditIssues(capture({ covered }), system);
    expect(issue).toMatch(
      /^Text is on the page but hidden behind something else at the mobile width[\s\S]*p\.label "For" is behind div\.set::after/,
    );
  });

  it("reports texts on top of each other", () => {
    const overlapping = [{ element: "p.plate", text: "For", over: "Start the debate" }];
    const [issue] = auditIssues(capture({ overlapping }), system);
    expect(issue).toMatch(
      /^Texts are on top of each other at the mobile width[\s\S]*p\.plate "For" and "Start the debate"/,
    );
  });

  it("reports a blank page, and nothing else about it", () => {
    expect(auditIssues(capture({ textLength: 0, colors: { "#ff0000": 1 } }), system)).toEqual([
      "The page renders blank at the mobile width (390px): nothing visible is on it. Check that the UI is mounted.",
    ]);
  });

  it("reports console errors even when the audit didn't run", () => {
    const issues = auditIssues(
      capture({}, { audit: "not json", consoleErrors: ["ReferenceError: x is not defined"] }),
      system,
    );
    expect(issues).toEqual([
      "The page logged errors while loading at the mobile width (390px):\n  ReferenceError: x is not defined",
    ]);
  });

  it("reports faint text once per colour pair, sideways scrolling and small tap targets on a phone", () => {
    const faint = {
      element: "p.note",
      text: "Saved",
      color: "#9ca3af",
      background: "#ffffff",
      ratio: 2.54,
      needed: 4.5,
    };
    const issues = auditIssues(
      capture({
        lowContrast: [faint, { ...faint, element: "span" }],
        scrollWidth: 480,
        smallTargets: [{ element: "button.icon", text: "", width: 16, height: 16 }],
        imagesWithoutAlt: 2,
      }),
      null,
    );
    expect(issues).toEqual([
      "Text is too faint to read at the mobile width (390px) (WCAG AA needs 4.5:1, or 3:1 for large text):\n" +
        '  p.note "Saved": #9ca3af on #ffffff is 2.54:1, needs 4.5:1',
      "The page is 480px wide on a 390px phone screen, so it scrolls sideways. Let the layout wrap or stack at narrow widths.",
      "Some controls are smaller than 24x24px, too small to tap at the mobile width (390px):\n  button.icon: 16x16px",
      '2 images have no alt text. Describe each image in alt, or use alt="" for a decorative one.',
    ]);
  });

  it("checks phone-only problems only at the mobile width", () => {
    const wide = capture({ scrollWidth: 1400, width: 1280 }, { viewport: DESKTOP_VIEWPORT });
    expect(auditIssues(wide, null)).toEqual([]);
  });

  it("reports fonts, sizes and colours the design system doesn't have", () => {
    const issues = auditIssues(
      capture({
        fonts: { Inter: 5, "Comic Sans MS": 3 },
        fontSizes: { "16": 5, "12": 2, "18": 2, "22": 1 },
        colors: { "#ffffff": 5, "#1f2a37": 4, "#3b82f6": 2 },
      }),
      system,
    );
    expect(issues).toEqual([
      expect.stringMatching(/is set in Comic Sans MS, which the design system doesn't use \(Fraunces, Inter\)/),
      expect.stringMatching(/font sizes outside the type scale \(14, 16, 20, 28 px\): 12, 18, 22 px\./),
      expect.stringMatching(/colours that aren't in the design system's palette: #3b82f6\./),
    ]);
  });
});

describe("isNearAny", () => {
  it("allows black, white and colours a rounding step from the palette", () => {
    const palette = [[31, 41, 55] as const];
    expect(isNearAny("#000000", palette)).toBe(true);
    expect(isNearAny("#fff", palette)).toBe(true);
    expect(isNearAny("#1f2a37", palette)).toBe(true);
    expect(isNearAny("#3b82f6", palette)).toBe(false);
  });
});

describe("measuredStyleText", () => {
  it("lists a page's most used colours, fonts and sizes for the planner", () => {
    expect(measuredStyleText(cleanAudit)).toBe(
      [
        "Colours, most used first: #ffffff, #1f2937",
        "Fonts: Inter",
        "Font sizes: 16, 28 px",
        "Corner radii: 6 px",
        "Spacings: 8, 16 px",
      ].join("\n"),
    );
    expect(measuredStyleText({ nope: true })).toBeUndefined();
  });
});
