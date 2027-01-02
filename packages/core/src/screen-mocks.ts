import { type Language, msg, type TextTag, textOf, translator } from "@larkcode/i18n";
import { MOCK_VIEWPORTS, MOCK_VIEWS, type MockViewport, mockViewsIn } from "@larkcode/schema";
import { z } from "zod";
import { everyForm } from "./document-language.js";

/** At most this many screens are mocked up in a High Level Design. */
export const MAX_SCREEN_MOCKS = 5;

/** The longest a mock's HTML may be: enough for a detailed screen, short enough to keep in every later prompt. */
export const MAX_MOCK_HTML = 24_000;

/**
 * A mockup of one main screen, as one self-contained HTML page styled the way the finished product should look. The
 * app draws it as a picture, so it shows the design without running anything.
 */
export const ScreenMockSchema = z.strictObject({
  /** The screen's name in the user's terms, such as "Today's tides". */
  screen: z.string().trim().min(1).max(80),
  /** What the screen is for and what the mock shows, in a sentence or two. */
  caption: z.string().trim().min(1).max(400),
  /** The views it is laid out for: one page, drawn once at each of their sizes. */
  views: z.array(z.enum(MOCK_VIEWS)).min(1),
  /** A whole HTML page with its CSS in a style element: no scripts, no outside files. */
  html: z.string().trim().min(1).max(MAX_MOCK_HTML),
});
export type ScreenMock = z.infer<typeof ScreenMockSchema>;

/** The largest terminal a mock is drawn for: what fits `MOCK_VIEWPORTS.terminal` at 14px. */
const TERMINAL_COLUMNS = 100;
const TERMINAL_ROWS = 30;

/** Has the planner ask which views to support, before it draws any. */
export const VIEWS_QUESTION_RULE =
  "views holds one more question, on top of those, for any work with a user interface: which views it should support. " +
  "Always ask it, unless the request, the platform or the existing project already settles it. A program or game that " +
  "opens its own window on a computer is desktop only and a terminal program terminal only, so there leave views null. " +
  "Fit it to the work: for a website or web app, whether it should be designed for phones and tablets as well as " +
  "desktops; for a phone app, whether for tablets as well. Its suggestions are whole sets of views, such as " +
  "“Desktop and phone”, “Desktop, tablet and phone” and “Desktop only”. Leave views null for work without a user " +
  "interface (a library, an API, a command that only prints text), and don't ask about views in questions.";

/** Has the planner write down the views the user wants. */
export const VIEWS_RULE =
  "- views: for work with a user interface, every view it supports: desktop, tablet, mobile (a phone) and terminal. " +
  "Take them from the user's answer or request. When nothing says, a website or web app supports desktop and mobile, a " +
  "phone app mobile, a desktop app desktop, and a full-screen terminal program terminal; record that as an assumption. " +
  "Empty for work without a user interface.";

/** How the planner draws the HLD's screen mocks. */
export const SCREEN_MOCK_RULES =
  "mocks: for work with a user interface (on the web, desktop, mobile or in a terminal), a mockup of each main screen (1 to " +
  `${MAX_SCREEN_MOCKS}, the most important first), so the user sees what the finished product will look like ` +
  "before anything is built. First give each kind of user the screen they spend most time on; draw no sheet of " +
  "states or components while one of those has no mock, but describe the states in designDirection. They replace wireframes: draw layouts here, not in designDirection. Each is a " +
  "whole, self-contained HTML page (the one exception to the HLD's no-code rule) styled exactly as the product " +
  "will be: the design system's colours, typefaces (with sensible fallback stacks, since web fonts can't load), " +
  "type scale, spacing and corner radii, in one style element. Treat it as a designer's polished mock, not a " +
  "wireframe: realistic content in the product's voice (real names, numbers and dates, never lorem ipsum), the " +
  "real navigation, controls and states, a clear hierarchy, and the design skills' guidance on a distinctive look. " +
  "Each mock's views are all the views the product supports, and it is drawn as a still picture in each (desktop is " +
  `${size("desktop")} pixels, tablet ${size("tablet")}, mobile ${size("mobile")}), so ` +
  "lay it out to fill each size and cut anything below it. Use no scripts, event handlers, forms that submit, or " +
  "outside files (no links to stylesheets, fonts or images). Inline the few icons it needs as SVG in one icon " +
  "library's style. Add an illustration only where the product will have one, built from a few simple shapes, and " +
  "show a photo as a plain tinted panel with a label. " +
  `Keep each under ${MAX_MOCK_HTML.toLocaleString("en")} characters. screen names the screen in the user's ` +
  "terms; caption says what it shows.\n" +
  "The mocks are also the design's code. A cheaper model with little sense of design builds the product by carrying " +
  "their markup and styles over exactly, so whatever they leave out will be improvised:\n" +
  "- Cover every distinct screen, the most important first, including its empty, loading and error states where they " +
  "look different: use one mock as a sheet of the remaining components and states when there are more than fit.\n" +
  "- A mock in several views is one page with a media query for each narrower view, not a page for each. Design every " +
  "view with the same care: decide what comes first on that screen, how each part is arranged and sized, and what " +
  "moves, rather than only stacking the desktop's parts. Where an illustration or a background needs another " +
  "composition on a narrow screen, draw that one too and show only the one that fits, so that nothing is stretched, " +
  "cut off or behind the text. Say where the layout changes, and look at it just above and below that width.\n" +
  "- Write the HTML and CSS as production code: semantic elements, clear class names, the tokens as custom " +
  "properties, flex and grid rather than fixed positions, no leftover or commented-out rules. Include the rules a " +
  "still picture can't show: hover, focus-visible, active, disabled and selected states, and transitions. Share the same tokens and class names between mocks.\n" +
  "- For a native app (SwiftUI, Qt, Flutter, WinUI), draw the platform's real controls and window, with sizes in its " +
  "points.\n" +
  "- For a terminal interface (a full-screen terminal app, menus, ASCII art, formatted output), use the view terminal " +
  `alone: one pre element at most ${TERMINAL_COLUMNS} columns by ${TERMINAL_ROWS} rows holding the exact characters, ` +
  "every space and line break included, at font-size 14px and line-height 20px on the terminal's background colour, " +
  "with a span and class for each coloured or bold run and the colours limited to ones a terminal can show. Align " +
  "every column and box by counting characters.\n" +
  "- When you revise an HLD, return the mocks the feedback doesn't affect exactly as they were. A change of the views " +
  "affects them all: lay each out for every view, and keep how it looks in the views it had.\n" +
  "Leave mocks empty for work without a user interface.";

function size(viewport: MockViewport): string {
  const { width, height } = MOCK_VIEWPORTS[viewport];
  return `${width} by ${height}`;
}

/** Tags and attributes that would run code or load something in a mock; the app never runs them either way. */
const ACTIVE_CONTENT = /<script\b|\son[a-z]+\s*=|javascript:/i;

/** A rule that lays a page out differently at another size. */
const RESPONSIVE_RULE = /@(?:media|container)\b/i;

/** A link to something outside the mock: a stylesheet, a font, an image or an import. */
const OUTSIDE_FILE = /(?:\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\/|@import\b|url\(\s*["']?\s*(?:https?:)?\/\/)/i;

/**
 * What is wrong with a full HLD's mocks that a retry may fix: a design direction without any, a view the product
 * supports that a mock leaves out or isn't laid out for, or scripts or outside files. Undefined when nothing is.
 */
export function mockProblems(draft: {
  designDirection: string;
  views: readonly MockViewport[];
  mocks: readonly ScreenMock[];
}): string | undefined {
  if (draft.designDirection.trim() === "") return undefined;
  if (draft.mocks.length === 0) {
    return "The HLD has a design direction but no mocks: add a styled HTML mock of each main screen, or in an existing product of each screen that changes.";
  }
  const problems: string[] = [];
  for (const view of draft.views) {
    const without = draft.mocks.filter((mock) => !mock.views.includes(view)).map((mock) => mock.screen);
    if (without.length > 0) {
      problems.push(
        `The mocks of ${quotedList(without)} leave out the ${view} view: lay each mock out for every view.`,
      );
    }
  }
  const fixed = draft.mocks.filter((mock) => mock.views.length > 1 && !RESPONSIVE_RULE.test(mock.html));
  if (fixed.length > 0) {
    problems.push(
      `The mocks of ${quotedList(fixed.map((mock) => mock.screen))} have the same layout in every view: design each ` +
        "view, with a media query for the narrower ones.",
    );
  }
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
  const loose = draft.mocks.filter((mock) => mock.views.includes("terminal") && !/<pre\b/i.test(mock.html));
  if (loose.length > 0) {
    problems.push(
      `The terminal mocks of ${quotedList(loose.map((mock) => mock.screen))} need their characters in a pre element, ` +
        "so that spaces and line breaks are kept.",
    );
  }
  return problems.length === 0 ? undefined : problems.join(" ");
}

/** The fence info word that marks a mock in `spec.md`; its views follow it, as in ```mock desktop mobile. */
export const MOCK_FENCE_LANG = "mock";

/**
 * The HLD's mocks as numbered Markdown sections, each a ```mock fence the app draws as a picture. Backticks in the
 * HTML become character references, so the HTML can't end its fence early.
 */
export function renderMocks(mocks: readonly ScreenMock[], language: Language = "en"): string {
  const say = translator(language);
  return mocks
    .map(
      (mock, i) =>
        `${say`### Mock ${i + 1}: ${mock.screen}`}\n\n` +
        `\`\`\`${MOCK_FENCE_LANG} ${mock.views.join(" ")}\n${mock.html.trim().replaceAll("`", "&#96;")}\n\`\`\`\n\n` +
        `_${say`${viewsLabel(mock.views, say)} mock.`}_ ${mock.caption}`,
    )
    .join("\n\n");
}

/** What starts the line in `spec.md` that lists the views the product supports. The user may edit it. */
const VIEWS_LABEL = msg("**Views:**");

/** The design direction's line with the views the product supports, or "" for none. */
export function renderViews(views: readonly MockViewport[], language: Language = "en"): string {
  return views.length === 0 ? "" : `${textOf(VIEWS_LABEL, language)} ${views.join(", ")}`;
}

/** The views a High Level Design says the product supports; empty when it doesn't, as in one written before it had to. */
export function viewsOf(spec: string): MockViewport[] {
  const labels = everyForm(VIEWS_LABEL);
  for (const line of spec.split("\n")) {
    const label = labels.find((form) => line.startsWith(form));
    if (label !== undefined) return mockViewsIn(line.slice(label.length));
  }
  return [];
}

/** "Desktop", "Desktop and mobile" or "Desktop, tablet and mobile". */
function viewsLabel(views: readonly MockViewport[], say: TextTag): string {
  const [first = "", ...rest] = views;
  const label = rest.length === 0 ? first : say`${[first, ...rest.slice(0, -1)].join(", ")} and ${rest.at(-1)}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** "“a”", "“a” and “b”", "“a”, “b” and “c”". */
function quotedList(names: readonly string[]): string {
  const quoted = names.map((name) => `“${name}”`);
  return quoted.length <= 1 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
}
