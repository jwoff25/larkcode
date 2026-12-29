import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hexToRgb } from "@larkcode/schema";
import type { SpecMock } from "./design-code.js";
import {
  isNearAny,
  PAGE_AUDIT_SCRIPT,
  type PageAudit,
  PageAuditSchema,
  type PageCapture,
  type PageRenderer,
  type TextStyle,
  type Viewport,
} from "./page-audit.js";

/** A mock of the HLD, rendered and measured the way the real page is. */
export interface MockCapture {
  mock: SpecMock;
  capture: PageCapture;
  audit: PageAudit;
}

/** Most elements one comparison reports, so the chunker gets a list it can work through. */
const MAX_DIFFERENCES = 15;

/** How many of a mock's texts a page must show to count as that screen. */
const MIN_SHARED_TEXTS = 3;

/** What goes at the top of a mock's head: read it as UTF-8, run and load nothing, and fill the window as the app does. */
const MOCK_HEAD =
  '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
  "style-src 'unsafe-inline'; img-src data:; font-src data:\"><style>body{margin:0}</style>";

/**
 * Renders the mocks at each of `viewports` they are laid out for and measures them with the page audit. A mock that can't be measured
 * is left out.
 * @throws Error when the renderer fails.
 */
export async function captureMocks(
  renderPage: PageRenderer,
  mocks: readonly SpecMock[],
  options: { viewports: readonly Viewport[]; signal?: AbortSignal },
): Promise<MockCapture[]> {
  const drawn = mocks.flatMap((mock) => {
    return options.viewports.filter((v) => mock.views.includes(v.name)).map((viewport) => ({ mock, viewport }));
  });
  if (drawn.length === 0) return [];
  const dir = await mkdtemp(join(tmpdir(), "larkcode-mocks-"));
  try {
    const captures: MockCapture[] = [];
    // One after another: the renderer opens a window for each.
    for (const [i, { mock, viewport }] of drawn.entries()) {
      const file = join(dir, `mock-${i + 1}.html`);
      await writeFile(file, withMockHead(mock.html));
      const [capture] = await renderPage.capture(pathToFileURL(file).href, {
        viewports: [viewport],
        script: PAGE_AUDIT_SCRIPT,
        signal: options.signal,
      });
      const audit = PageAuditSchema.safeParse(capture?.audit);
      if (capture !== undefined && audit.success) captures.push({ mock, capture, audit: audit.data });
    }
    return captures;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** `html` with `MOCK_HEAD` first in its head, after any doctype so the page stays in standards mode. */
export function withMockHead(html: string): string {
  const anchor = [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i].map((tag) => tag.exec(html)).find(Boolean);
  if (!anchor) return `<!doctype html>${MOCK_HEAD}${html}`;
  const end = anchor.index + anchor[0].length;
  return html.slice(0, end) + MOCK_HEAD + html.slice(end);
}

/**
 * The mock that shows the screen a page was captured at: the one of the same viewport that shares the most texts with
 * it. Undefined when none shares enough to be sure.
 */
export function mockShownBy(capture: PageCapture, mocks: readonly MockCapture[]): MockCapture | undefined {
  const texts = new Set(textsOf(capture).map(textKey));
  let best: MockCapture | undefined;
  let bestShared = MIN_SHARED_TEXTS - 1;
  for (const candidate of mocks) {
    if (candidate.capture.viewport.name !== capture.viewport.name) continue;
    const shared = [...new Set(candidate.audit.texts.map(textKey))].filter((key) => texts.has(key)).length;
    if (shared > bestShared) {
      best = candidate;
      bestShared = shared;
    }
  }
  return best;
}

/** The page as it was earlier, to tell what a chunk changed from what it found. */
export interface EarlierPages {
  /**
   * The page just before the chunk. An element the chunk left as it was is never reported. Nor is a difference that
   * came up during the task, even on new elements: the user made it (a changed colour token, say) or accepted it.
   */
  before?: PageCapture;
  /** The page when the task began: the look the mocks may be there to replace, so its differences aren't accepted. */
  start?: PageCapture;
  /** Whether a text on the page is one a later chunk is there to style, so it may differ for now. */
  isForLater?: (text: string) => boolean;
}

/**
 * Where a captured page differs from its mock, as an instruction for the chunker, or nothing. Elements are paired by
 * their text, so parts that aren't built yet and real data in place of sample data are never reported, and no model
 * is needed to tell. Differences the chunk didn't cause are left out too (see `EarlierPages`).
 */
export function mockDifferences(
  capture: PageCapture,
  shown: MockCapture | undefined,
  { before, start, isForLater }: EarlierPages = {},
): string[] {
  if (shown === undefined) return [];
  const phrases = (page: PageCapture | undefined) =>
    page === undefined ? [] : differingElements(page, shown).flatMap((element) => element.differences);
  const atStart = new Set(phrases(start));
  const accepted = new Set(phrases(before).filter((difference) => !atStart.has(difference)));
  const styledBefore = before === undefined ? new Map<string, TextStyle>() : stylesByText(textsOf(before));
  const differences = differingElements(capture, shown).flatMap(({ actual, differences: all }) => {
    if (isForLater?.(actual.text)) return [];
    const earlier = styledBefore.get(textKey(actual));
    if (earlier !== undefined && styleDifferences(actual, earlier).length === 0) return [];
    const found = all.filter((difference) => !accepted.has(difference));
    return found.length === 0 ? [] : [`  "${actual.text.slice(0, 60)}" (${actual.element}): ${found.join("; ")}`];
  });
  if (differences.length === 0) return [];
  const more = differences.length - MAX_DIFFERENCES;
  return [
    `The page doesn't match its approved mock “${shown.mock.screen}” at the ${capture.viewport.name} width ` +
      `(${capture.viewport.width}px). Measured on both:\n${differences.slice(0, MAX_DIFFERENCES).join("\n")}` +
      (more > 0 ? `\n  and ${more} more elements, probably for the same reasons` : "") +
      "\nUse the mock's exact values for these, and leave the rest of the page as it is.",
  ];
}

/** The elements a page shares with a mock that are styled differently, with what to change in each. */
function differingElements(capture: PageCapture, shown: MockCapture): { actual: TextStyle; differences: string[] }[] {
  const page = stylesByText(textsOf(capture));
  return [...stylesByText(shown.audit.texts)].flatMap(([key, wanted]) => {
    const actual = page.get(key);
    const differences = actual === undefined ? [] : styleDifferences(actual, wanted);
    return actual === undefined || differences.length === 0 ? [] : [{ actual, differences }];
  });
}

/** The texts a captured page shows. */
export function textsShownOn(capture: PageCapture): string[] {
  return textsOf(capture).map((style) => style.text);
}

function textsOf(capture: PageCapture): TextStyle[] {
  const audit = PageAuditSchema.safeParse(capture.audit);
  return audit.success ? audit.data.texts : [];
}

function textKey(style: TextStyle): string {
  return style.text.toLowerCase();
}

/** Each text's style, leaving out a text that appears in more than one style: which is which can't be told. */
function stylesByText(texts: readonly TextStyle[]): Map<string, TextStyle> {
  const styles = new Map<string, TextStyle>();
  const ambiguous = new Set<string>();
  for (const style of texts) {
    const key = textKey(style);
    const seen = styles.get(key);
    if (seen === undefined) styles.set(key, style);
    else if (styleDifferences(seen, style).length > 0) ambiguous.add(key);
  }
  for (const key of ambiguous) styles.delete(key);
  return styles;
}

/** What to change in `actual` to make it `wanted`, one phrase per property. */
function styleDifferences(actual: TextStyle, wanted: TextStyle): string[] {
  const found: string[] = [];
  const px = (name: string, is: number | null, should: number | null, tolerance: number) => {
    if (is !== null && should !== null && Math.abs(is - should) > tolerance) {
      found.push(`${name} is ${is}px, should be ${should}px`);
    }
  };
  const color = (name: string, is: string | null, should: string | null) => {
    if (is !== null && should !== null && !isSameColor(is, should)) found.push(`${name} is ${is}, should be ${should}`);
  };
  if (familyKey(actual.family) !== familyKey(wanted.family)) {
    found.push(`font is ${actual.family}, should be ${wanted.family}`);
  }
  px("font size", actual.size, wanted.size, 0.5);
  if (actual.weight !== wanted.weight) found.push(`font weight is ${actual.weight}, should be ${wanted.weight}`);
  px("line height", actual.lineHeight, wanted.lineHeight, 1);
  px("letter spacing", actual.letterSpacing, wanted.letterSpacing, 0.1);
  if (actual.transform !== wanted.transform) {
    found.push(`text-transform is ${actual.transform}, should be ${wanted.transform}`);
  }
  color("text colour", actual.color, wanted.color);
  color("background", actual.background, wanted.background);
  if (wanted.box !== null && actual.box !== null) {
    if (!(actual.box.isRound && wanted.box.isRound)) {
      px("corner radius of its box", actual.box.radius, wanted.box.radius, 1);
    }
    px("border width of its box", actual.box.borderWidth, wanted.box.borderWidth, 0.5);
    if (actual.box.borderWidth > 0 && wanted.box.borderWidth > 0) {
      color("border colour of its box", actual.box.borderColor, wanted.box.borderColor);
    }
    if (actual.box.hasShadow !== wanted.box.hasShadow) {
      found.push(wanted.box.hasShadow ? "its box needs the mock's shadow" : "its box has a shadow the mock doesn't");
    }
    // Only a button or a chip: a card's inner spacing can be made with margins or gaps just as well.
    const [is, should] = [actual.box.padding, wanted.box.padding];
    if (is !== null && should !== null && is.some((side, i) => Math.abs(side - (should[i] ?? 0)) > 1)) {
      found.push(`padding is ${is.join(" ")} px, should be ${should.join(" ")} px (top right bottom left)`);
    }
  }
  return found;
}

function isSameColor(a: string, b: string): boolean {
  const rgb = hexToRgb(b);
  return a === b || hexToRgb(a).every((channel, i) => Math.abs(channel - (rgb[i] ?? 0)) <= COLOR_TOLERANCE);
}

/** How far apart two measured colours may be, per channel, before a person could tell. */
const COLOR_TOLERANCE = 3;

/** A font family to compare: Next.js serves Inter as `__Inter_a1b2c3` or `Inter Fallback`. */
function familyKey(family: string): string {
  return family
    .replace(/^__/, "")
    .replace(/_[0-9a-f]{6}$/i, "")
    .replace(/[ _]fallback$/i, "")
    .replaceAll("_", " ")
    .replace(/ variable$/i, "")
    .toLowerCase();
}

/**
 * `audit` without what the `approved` pages (the mocks, and the page before the chunk) do too: colours, fonts, font
 * sizes, text contrast, stretched pictures and hidden texts that the user has already accepted. Otherwise the design system checks would send the chunker
 * away from the mock, or back over the user's own changes.
 */
export function withoutApproved(audit: unknown, approvedPages: readonly PageCapture[]): unknown {
  const parsed = PageAuditSchema.safeParse(audit);
  if (!parsed.success || approvedPages.length === 0) return audit;
  const approved = approvedPages.flatMap((page) => {
    const approvedAudit = PageAuditSchema.safeParse(page.audit);
    return approvedAudit.success ? [approvedAudit.data] : [];
  });
  const colors = approved.flatMap((a) => Object.keys(a.colors)).map(hexToRgb);
  const fonts = new Set(approved.flatMap((a) => Object.keys(a.fonts)).map(familyKey));
  const sizes = new Set(approved.flatMap((a) => Object.keys(a.fontSizes)));
  const faint = new Set(approved.flatMap((a) => a.lowContrast.map(contrastPair)));
  const stretched = new Set(approved.flatMap((a) => (a.stretched ?? []).map((item) => item.element)));
  const covered = new Set(approved.flatMap((a) => (a.covered ?? []).map((item) => item.text)));
  const overlapping = new Set(approved.flatMap((a) => (a.overlapping ?? []).map(overlapKey)));
  const page = parsed.data;
  return {
    ...page,
    colors: omitKeys(page.colors, (color) => isNearAny(color, colors)),
    fonts: omitKeys(page.fonts, (font) => fonts.has(familyKey(font))),
    fontSizes: omitKeys(page.fontSizes, (size) => sizes.has(size)),
    lowContrast: page.lowContrast.filter((item) => !faint.has(contrastPair(item))),
    stretched: page.stretched?.filter((item) => !stretched.has(item.element)),
    covered: page.covered?.filter((item) => !covered.has(item.text)),
    overlapping: page.overlapping?.filter((item) => !overlapping.has(overlapKey(item))),
  } satisfies PageAudit;
}

function overlapKey(item: { text: string; over: string }): string {
  return [item.text, item.over].sort().join("|");
}

function contrastPair(item: { color: string; background: string }): string {
  return `${item.color}/${item.background}`;
}

function omitKeys(counts: Record<string, number>, isOmitted: (key: string) => boolean): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).filter(([key]) => !isOmitted(key)));
}
