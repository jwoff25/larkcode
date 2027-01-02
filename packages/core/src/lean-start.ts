import { type Message, msg } from "@larkcode/i18n";
import { mockSections, type SplitDesign } from "./design-code.js";
import { everyForm } from "./document-language.js";
import { UI_SKILLS, WEB_UI_SKILLS } from "./ui-skills.js";

/** What a heading says, in every language a design can be in. */
function headingNames(heading: Message): string[] {
  return everyForm(heading).map((form) => form.replace(/^#+ /, ""));
}

/** A part of the designs a prompt leaves out, for the model to read when it needs it. */
export interface HeldBackPart {
  name: string;
  text: string;
}

/** The designs a chunk's prompt can start with. */
type Designs = SplitDesign & { lld: string };

/**
 * The sections of the High and Low Level Design a chunk seldom needs: they explain the choices, or list files its plan
 * entry already names. Any other section stays, also the architecture and the assumptions: those say how parts have to
 * fit together, and a model that isn't shown a requirement seldom asks for it.
 */
const HELD_BACK_SPEC_SECTIONS: ReadonlySet<string> = new Set(
  [msg("## Background"), msg("## Risks"), msg("## Checks"), msg("## Skills")].flatMap(headingNames),
);
const HELD_BACK_LLD_SECTIONS: ReadonlySet<string> = new Set(
  [msg("## File structure"), msg("## Diagrams")].flatMap(headingNames),
);

/**
 * `designs` without what the chunk can start without, and those parts: the sections above, and the mocks it doesn't
 * build. The mocks it builds stay whole; when the chunk doesn't say which those are, all of them do.
 */
export function leanDesigns<T extends Designs>(designs: T): { designs: T; heldBack: HeldBackPart[] } {
  const spec = holdBackSections(designs.spec, HELD_BACK_SPEC_SECTIONS, "High Level Design");
  const lld = holdBackSections(designs.lld, HELD_BACK_LLD_SECTIONS, "Low Level Design");
  const { neededMocks } = designs;
  const mocks = mockSections(designs.designCode).map((mock, i) => ({
    name: `Mock ${i + 1}${mock.screen === "" ? "" : `: ${mock.screen}`}`,
    text: mock.text,
    isNeeded: neededMocks === undefined || neededMocks.includes(i + 1),
  }));
  return {
    designs: {
      ...designs,
      spec: spec.kept,
      lld: lld.kept,
      designCode: mocks.flatMap(({ text, isNeeded }) => (isNeeded ? [text] : [])).join("\n\n"),
    },
    heldBack: [
      ...spec.heldBack,
      ...lld.heldBack,
      ...mocks.flatMap(({ name, text, isNeeded }) => (isNeeded ? [] : [{ name, text }])),
    ],
  };
}

/**
 * The built-in skills a chunk can do without: the design ones when it copies approved mocks, which already hold every
 * decision those skills help to make.
 */
export function skillsNotNeeded({ neededMocks = [] }: Pick<SplitDesign, "neededMocks">): readonly string[] {
  return neededMocks.length === 0 ? [] : [...UI_SKILLS, ...WEB_UI_SKILLS];
}

/** Takes the sections called one of `names` out of a design's Markdown. */
function holdBackSections(
  markdown: string,
  names: ReadonlySet<string>,
  design: string,
): { kept: string; heldBack: HeldBackPart[] } {
  const sections = sectionsOf(markdown);
  return {
    kept: sections.flatMap(({ heading, text }) => (names.has(heading) ? [] : [text])).join("\n"),
    heldBack: sections.flatMap(({ heading, text }) =>
      names.has(heading) ? [{ name: `${design}: ${heading}`, text: text.trim() }] : [],
    ),
  };
}

/**
 * Markdown cut before each `## ` heading outside a code fence; joined with newlines, the texts are `markdown` again.
 * The part before the first heading has the heading "".
 */
function sectionsOf(markdown: string): { heading: string; text: string }[] {
  const sections: { heading: string; lines: string[] }[] = [{ heading: "", lines: [] }];
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === undefined) fence = mark;
    else if (mark?.startsWith(fence) && line.trim() === mark) fence = undefined;
    const heading = fence === undefined ? /^## +(.+?)\s*$/.exec(line)?.[1] : undefined;
    if (heading !== undefined) sections.push({ heading, lines: [] });
    sections.at(-1)?.lines.push(line);
  }
  return sections
    .filter(({ lines }) => lines.length > 0)
    .map(({ heading, lines }) => ({ heading, text: lines.join("\n") }));
}
