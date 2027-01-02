import { estimateTokens } from "@larkcode/providers";
import { type MockViewport, mockViewsIn, type PlanChunk } from "@larkcode/schema";
import { MOCK_FENCE_LANG } from "./screen-mocks.js";

/** A screen mock as `spec.md` holds it now, which the user may have edited since the planner drew it. */
export interface SpecMock {
  /** The screen's name, or "" for a mock whose heading was removed. */
  screen: string;
  /** The views it is laid out for, widest first. */
  views: MockViewport[];
  html: string;
}

/** A mock's heading (when it has one) and its ```mock fence, as `renderMocks` writes them. */
const MOCK_SECTION = new RegExp(
  `(?:^### \\S+ \\d+: ([^\\r\\n]*)\\s+)?^\`\`\`${MOCK_FENCE_LANG}\\b([^\\r\\n]*)\\r?\\n([\\s\\S]*?)\\r?\\n\`\`\`[ \\t]*\\r?$`,
  "gm",
);

/** The text of each mock in some design code, heading and fence included, with its screen's name ("" without a heading). */
export function mockSections(designCode: string): { screen: string; text: string }[] {
  return [...designCode.matchAll(MOCK_SECTION)].map(([text, screen = ""]) => ({
    screen: screen.trim(),
    text: text.trim(),
  }));
}

/** The screen mocks in a High Level Design, in order; none for work without a user interface. */
export function mocksOf(spec: string): SpecMock[] {
  return [...spec.matchAll(MOCK_SECTION)].map(([, screen = "", words = "", html = ""]) => ({
    screen: screen.trim(),
    views: viewsNamed(words),
    html,
  }));
}

/** The views a mock's fence names; desktop when it names none. */
function viewsNamed(words: string): MockViewport[] {
  const views = mockViewsIn(words);
  return views.length === 0 ? ["desktop"] : views;
}

/**
 * How a model that writes code uses the mocks: as finished design code to carry over, not as a picture to
 * reinterpret. The planner designs once, so a cheaper chunker needs no design sense of its own.
 */
export const DESIGN_CODE_RULE =
  "The HLD's mocks are the finished design code, made by the designer and approved by the user. Your job is to carry " +
  "the design over exactly, not to design. For every part of a mocked screen this work builds:\n" +
  "- Start from the mock's own markup and CSS. Keep its structure, order, wording, icons (copy the SVG) and every " +
  "value: colours, gradients, font families, sizes, weights, line heights, letter spacing, padding, gaps, widths, " +
  "radii, borders, shadows, breakpoints, transitions, and hover, focus and other states. Never round a value to a " +
  "framework's nearest default, simplify, restyle or add decoration.\n" +
  "- Change only what the product needs: split it into the project's components, replace sample data with real data " +
  "and wire in behaviour. In another styling system (Tailwind, CSS modules, SwiftUI, Qt, a terminal library) use " +
  "the exact equivalent, with an arbitrary value such as p-[18px] where no token matches. When a component kit is " +
  "used, override its defaults until it looks like the mock.\n" +
  "- Names, numbers, topics and messages in a mock are samples: never ship one as a default, a prefilled field or " +
  "fixed text. A field is empty until the user, or what the product knows of them, fills it.\n" +
  "- Load the real fonts the mock names, since the mock itself could only fall back.\n" +
  "- A terminal mock is a grid of characters: copy its text, box drawing, ASCII art, spacing and alignment character " +
  "for character, and its colours as the terminal's equivalents. Keep art in a literal that preserves spaces and " +
  "backslashes. Once a mocked screen is complete, include a test that renders it with the mock's sample data at the " +
  "mock's width, without colour codes, and compares it with the mock's text line by line.\n" +
  "- A mock in several views is one page, and each view is exact: carry over its media queries with the layout, sizes " +
  "and drawing of every view, at the same widths. Where a view has its own drawing, make sure that each width shows " +
  "exactly one: a rule such as `.chart svg { display: block }` silently beats a `.chart-phone { display: none }`.\n" +
  "- For a screen or state with no mock, reuse the mocks' components and values.\n" +
  "- Build only the parts in scope now, but build those completely: the line budget is never a reason to leave out " +
  "styling.\n" +
  "- The user's own edits, conventions and later decisions win over a mock. Code already in the project that differs " +
  "from one was accepted that way: never change it back, and follow it in new code (use its changed colour, say), unless restyling that code is what " +
  "this work is for.";

/** `DESIGN_CODE_RULE` as a prompt part when `spec` has mocks in it, or nothing. */
export function designCodeRuleFor(spec: string): string[] {
  return mocksOf(spec).length === 0 ? [] : [DESIGN_CODE_RULE];
}

/** Tells whoever writes the plan to divide the mocked screens between the chunks. */
export const DESIGN_PLAN_RULE =
  "The HLD's mocks are finished design code that the chunks carry over exactly. Between them, the chunks must cover " +
  "every part and state of every mocked screen. Each chunk that builds user interface names its mock and the parts of " +
  "it to carry over in its intent or items (such as “the sidebar of Mock 1”), and says so rather than describing the " +
  "look again in other words. The tokens and fonts the mocks share arrive with the first chunk that shows them. For a " +
  "terminal mock, the chunk that completes a screen includes the test that compares its output with the mock. A chunk that builds " +
  "part of a screen builds it in all of its mock's views; never leave one for a later chunk.";

/** A design split for a prompt that writes code: the text, and the mocks' code on its own. */
export interface SplitDesign {
  /** The HLD with each mock's code replaced by a pointer to the design code. */
  spec: string;
  /** The mocks in full, in the HLD's order; "" when the HLD has none. */
  designCode: string;
  /** The numbers of the mocks the chunk builds, which are never left out; unset when it doesn't say, so all of them. */
  neededMocks?: readonly number[];
}

/**
 * Takes the mocks out of `spec`, so that a model with a small context window can be given a summary of the text without
 * losing the design code to it (see `fitInput`). The mocks keep their order, whichever `chunk` needs, so every chunk's
 * request starts the same and the provider's prompt cache covers them.
 */
export function splitDesignCode(
  spec: string,
  chunk: Pick<PlanChunk, "title" | "intent"> & Partial<Pick<PlanChunk, "items" | "verify">>,
): SplitDesign {
  const words = [chunk.title, chunk.intent, ...(chunk.items ?? []).map((item) => item.detail), chunk.verify ?? ""]
    .join("\n")
    .toLowerCase();
  const named = mockNumbersIn(words);
  const neededMocks = mocksOf(spec).flatMap(({ screen }, i) =>
    named.has(i + 1) || (screen !== "" && words.includes(screen.toLowerCase())) ? [i + 1] : [],
  );
  return { ...withoutMocks(spec), ...(neededMocks.length === 0 ? {} : { neededMocks }) };
}

/** `spec` with a pointer in place of each mock's code, and that code on its own. */
export function withoutMocks(spec: string): Pick<SplitDesign, "spec" | "designCode"> {
  return {
    spec: spec.replace(MOCK_SECTION, (_match, screen?: string) =>
      screen === undefined ? "_(A mock: see the design code.)_" : `### Mock: ${screen}\n\n_(See the design code.)_`,
    ),
    designCode: mockSections(spec)
      .map(({ text }) => text)
      .join("\n\n"),
  };
}

/** "mock 2", "mocks 1, 2 and 3" or "mocks 1–3", in lower case. */
const MOCK_NUMBERS = /\bmocks?\s+(\d+(?:(?:\s*(?:,\s*and|,|and|&|or|to|through|[-–—])\s*)(?:mock\s+)?\d+)*)/g;
const NUMBER_OR_RANGE = /(\d+)(?:\s*(?:to|through|[-–—])\s*(?:mock\s+)?(\d+))?/g;

/** The numbers of the mocks a chunk's `words` name. */
function mockNumbersIn(words: string): Set<number> {
  const numbers = new Set<number>();
  for (const [, list = ""] of words.matchAll(MOCK_NUMBERS)) {
    for (const [, first, last = first] of list.matchAll(NUMBER_OR_RANGE)) {
      // A design has a handful of mocks: a larger number is a size that follows the mock's name.
      for (let n = Number(first); n <= Math.min(Number(last), MAX_MOCK_NUMBER); n++) numbers.add(n);
    }
  }
  return numbers;
}

const MAX_MOCK_NUMBER = 50;

/** The design code and how to use it, as parts of a prompt; nothing when there is none. */
export function renderDesignCode(designCode: string | undefined): string[] {
  return designCode ? [`${DESIGN_CODE_RULE}\n\nThe design code:\n\n${designCode}`] : [];
}

/**
 * `designCode` in about `maxTokens`: the mocks in `needed` always and whole, however long, and of the others, whole and
 * from the first, as many as still fit. `dropped` names the rest. Without `needed`, all of them are.
 */
export function fitDesignCode(
  designCode: string,
  maxTokens: number,
  needed?: readonly number[],
): { designCode: string; dropped: string[] } {
  const mocks = mockSections(designCode).map(({ text, screen }, i) => ({
    text,
    screen: screen || "a mock",
    tokens: estimateTokens(text),
    isNeeded: needed === undefined || needed.includes(i + 1),
  }));
  let room = maxTokens;
  for (const mock of mocks) if (mock.isNeeded) room -= mock.tokens;
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const { text, screen, tokens, isNeeded } of mocks) {
    if (!isNeeded && tokens > room) {
      dropped.push(screen);
      continue;
    }
    kept.push(text);
    if (!isNeeded) room -= tokens;
  }
  if (dropped.length > 0) kept.push(`(Mocks left out because this chunk doesn't build them: ${dropped.join(", ")}.)`);
  return { designCode: kept.join("\n\n"), dropped };
}
