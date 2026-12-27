import { estimateTokens } from "@larkcode/providers";
import { MOCK_VIEWPORTS, type MockViewport, type PlanChunk } from "@larkcode/schema";
import { MOCK_FENCE_LANG } from "./screen-mocks.js";

/** A screen mock as `spec.md` holds it now, which the user may have edited since the planner drew it. */
export interface SpecMock {
  /** The screen's name, or "" for a mock whose heading was removed. */
  screen: string;
  viewport: MockViewport;
  html: string;
}

/** A mock's heading (when it has one) and its ```mock fence, as `renderMocks` writes them. */
const MOCK_SECTION = new RegExp(
  `(?:^### Mock \\d+: ([^\\r\\n]*)\\s+)?^\`\`\`${MOCK_FENCE_LANG}\\b[ \\t]*(\\w*)[^\\r\\n]*\\r?\\n([\\s\\S]*?)\\r?\\n\`\`\`[ \\t]*\\r?$`,
  "gm",
);

/** The screen mocks in a High Level Design, in order; none for work without a user interface. */
export function mocksOf(spec: string): SpecMock[] {
  return [...spec.matchAll(MOCK_SECTION)].map(([, screen = "", viewport = "", html = ""]) => ({
    screen: screen.trim(),
    viewport: isMockViewport(viewport) ? viewport : "desktop",
    html,
  }));
}

function isMockViewport(word: string): word is MockViewport {
  return Object.hasOwn(MOCK_VIEWPORTS, word);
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
  "- Load the real fonts the mock names, since the mock itself could only fall back.\n" +
  "- A terminal mock is a grid of characters: copy its text, box drawing, ASCII art, spacing and alignment character " +
  "for character, and its colours as the terminal's equivalents. Keep art in a literal that preserves spaces and " +
  "backslashes. Once a mocked screen is complete, include a test that renders it with the mock's sample data at the " +
  "mock's width, without colour codes, and compares it with the mock's text line by line.\n" +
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
  "terminal mock, the chunk that completes a screen includes the test that compares its output with the mock.";

/** A design split for a prompt that writes code: the text, and the mocks' code on its own. */
export interface SplitDesign {
  /** The HLD with each mock's code replaced by a pointer to the design code. */
  spec: string;
  /** The mocks in full, the ones the chunk names first; "" when the HLD has none. */
  designCode: string;
}

/**
 * Takes the mocks out of `spec`, so that a model with a small context window can be given a summary of the text without
 * losing the design code to it (see `fitInput`). The mocks `chunk` names come first: they are the last to be cut.
 */
export function splitDesignCode(
  spec: string,
  chunk: Pick<PlanChunk, "title" | "intent"> & Partial<Pick<PlanChunk, "items">>,
): SplitDesign {
  const words = [chunk.title, chunk.intent, ...(chunk.items ?? []).map((item) => item.detail)].join("\n").toLowerCase();
  const sections = [...spec.matchAll(MOCK_SECTION)].map((match, i) => ({
    text: match[0].trim(),
    isNamed: new RegExp(`\\bmock ${i + 1}\\b`).test(words) || (!!match[1] && words.includes(match[1].toLowerCase())),
  }));
  const ordered = [...sections.filter((s) => s.isNamed), ...sections.filter((s) => !s.isNamed)];
  return {
    spec: spec.replace(MOCK_SECTION, (_match, screen?: string) =>
      screen === undefined ? "_(A mock: see the design code.)_" : `### Mock: ${screen}\n\n_(See the design code.)_`,
    ),
    designCode: ordered.map((section) => section.text).join("\n\n"),
  };
}

/** The design code and how to use it, as parts of a prompt; nothing when there is none. */
export function renderDesignCode(designCode: string | undefined): string[] {
  return designCode ? [`${DESIGN_CODE_RULE}\n\nThe design code:\n\n${designCode}`] : [];
}

/** As many of `designCode`'s mocks, whole and from the first, as fit in `maxTokens`, and the names of the rest. */
export function fitDesignCode(designCode: string, maxTokens: number): { designCode: string; dropped: string[] } {
  const kept: string[] = [];
  const dropped: string[] = [];
  let tokens = 0;
  for (const match of designCode.matchAll(MOCK_SECTION)) {
    const size = estimateTokens(match[0]);
    if (tokens + size <= maxTokens) {
      kept.push(match[0].trim());
      tokens += size;
    } else dropped.push(match[1] ?? "a mock");
  }
  return { designCode: kept.join("\n\n"), dropped };
}
