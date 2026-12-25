import { MOCK_VIEWPORTS } from "@larkcode/schema";
import { z } from "zod";

/** At most this many screens are mocked up in a High Level Design. */
export const MAX_SCREEN_MOCKS = 3;

/** The longest a mock's HTML may be: enough for a detailed screen, short enough to keep in every later prompt. */
export const MAX_MOCK_HTML = 12_000;

/**
 * A mockup of one main screen, as one self-contained HTML page styled the way the finished product should look. The
 * app draws it as a picture, so it shows the design without running anything.
 */
export const ScreenMockSchema = z.strictObject({
  /** The screen's name in the user's terms, such as "Today's tides". */
  screen: z.string().trim().min(1).max(80),
  /** What the screen is for and what the mock shows, in a sentence or two. */
  caption: z.string().trim().min(1).max(400),
  viewport: z.enum(["desktop", "mobile"]),
  /** A whole HTML page with its CSS in a style element: no scripts, no outside files. */
  html: z.string().trim().min(1).max(MAX_MOCK_HTML),
});
export type ScreenMock = z.infer<typeof ScreenMockSchema>;

/** How the planner draws the HLD's screen mocks. */
export const SCREEN_MOCK_RULES =
  "mocks: for work with a user interface, a mockup of each main screen (1 to " +
  `${MAX_SCREEN_MOCKS}, the most important first), so the user sees what the finished product will look like ` +
  "before anything is built. They replace ASCII wireframes: draw layouts here, not in designDirection. Each is a " +
  "whole, self-contained HTML page (the one exception to the HLD's no-code rule) styled exactly as the product " +
  "will be: the design system's colours, typefaces (with sensible fallback stacks, since web fonts can't load), " +
  "type scale, spacing and corner radii, in one style element. Treat it as a designer's polished mock, not a " +
  "wireframe: realistic content in the product's voice (real names, numbers and dates, never lorem ipsum), the " +
  "real navigation, controls and states, a clear hierarchy, and the design skills' guidance on a distinctive look. " +
  `It is drawn as a still picture at the viewport you name (desktop is ${size("desktop")} pixels, mobile ` +
  `${size("mobile")}), so ` +
  "lay it out to fill that size and cut anything below it. Use no scripts, event handlers, forms that submit, or " +
  "outside files (no links to stylesheets, fonts or images). Inline the few icons it needs as SVG in one icon " +
  "library's style. Add an illustration only where the product will have one, built from a few simple shapes, and " +
  "show a photo as a plain tinted panel with a label. " +
  `Keep each under ${MAX_MOCK_HTML.toLocaleString("en")} characters. screen names the screen in the user's ` +
  "terms; caption says what it shows. Leave mocks empty for work without a user interface.";

function size(viewport: keyof typeof MOCK_VIEWPORTS): string {
  const { width, height } = MOCK_VIEWPORTS[viewport];
  return `${width} by ${height}`;
}

/** Tags and attributes that would run code or load something in a mock; the app never runs them either way. */
const ACTIVE_CONTENT = /<script\b|\son[a-z]+\s*=|javascript:/i;

/** A link to something outside the mock: a stylesheet, a font, an image or an import. */
const OUTSIDE_FILE = /(?:\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\/|@import\b|url\(\s*["']?\s*(?:https?:)?\/\/)/i;

/**
 * What is wrong with a full HLD's mocks that a retry may fix: a design direction without any, or mocks with scripts
 * or outside files. Undefined when nothing is.
 */
export function mockProblems(draft: { designDirection: string; mocks: readonly ScreenMock[] }): string | undefined {
  if (draft.designDirection.trim() === "") return undefined;
  if (draft.mocks.length === 0) {
    return "The HLD has a design direction but no mocks: add a styled HTML mock of each main screen.";
  }
  const problems: string[] = [];
  const active = draft.mocks.filter((mock) => ACTIVE_CONTENT.test(mock.html)).map((mock) => mock.screen);
  if (active.length > 0) {
    problems.push(`The mocks of ${quotedList(active)} have scripts or event handlers; mocks are still pictures.`);
  }
  const linked = draft.mocks.filter((mock) => OUTSIDE_FILE.test(mock.html)).map((mock) => mock.screen);
  if (linked.length > 0) {
    problems.push(
      `The mocks of ${quotedList(linked)} load outside files, which can't load in a mock: inline the CSS and draw ` +
        "icons as inline SVG, and show a photo as a plain tinted panel with a label.",
    );
  }
  return problems.length === 0 ? undefined : problems.join(" ");
}

/** The fence info word that marks a mock in `spec.md`; the viewport follows it, as in ```mock desktop. */
export const MOCK_FENCE_LANG = "mock";

/**
 * The HLD's mocks as numbered Markdown sections, each a ```mock fence the app draws as a picture. Backticks in the
 * HTML become character references, so the HTML can't end its fence early.
 */
export function renderMocks(mocks: readonly ScreenMock[]): string {
  return mocks
    .map(
      (mock, i) =>
        `### Mock ${i + 1}: ${mock.screen}\n\n` +
        `\`\`\`${MOCK_FENCE_LANG} ${mock.viewport}\n${mock.html.trim().replaceAll("`", "&#96;")}\n\`\`\`\n\n` +
        `_${mock.viewport === "mobile" ? "Mobile" : "Desktop"} mock._ ${mock.caption}`,
    )
    .join("\n\n");
}

/** "“a”", "“a” and “b”", "“a”, “b” and “c”". */
function quotedList(names: readonly string[]): string {
  const quoted = names.map((name) => `“${name}”`);
  return quoted.length <= 1 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
}
