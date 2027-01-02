import { t } from "@larkcode/i18n";
import type { MessageImage, ModelProvider } from "@larkcode/providers";
import type { Command, DesignFile, PlanChunk, Preview } from "@larkcode/schema";
import { z } from "zod";
import { narrate, narrateOpen, trackActivity } from "./activity.js";
import type { CheckWorktree } from "./checks.js";
import { mocksOf, type SpecMock, splitDesignCode } from "./design-code.js";
import { offPaletteIssues, renderDesignSystem, withColors } from "./design-system.js";
import { isHeading } from "./document-language.js";
import { errorMessage, LarkCodeError } from "./errors.js";
import type { GitHelper } from "./git.js";
import { captureMocks, type MockCapture, mockDifferences, mockShownBy, withoutApproved } from "./mock-compare.js";
import { placementDifferences } from "./mock-placement.js";
import {
  auditIssues,
  DESKTOP_VIEWPORT,
  MOBILE_VIEWPORT,
  PAGE_AUDIT_SCRIPT,
  type PageCapture,
  type PageRenderer,
  VIEWPORTS,
  type Viewport,
} from "./page-audit.js";
import type { Picture } from "./picture-review.js";
import { detectStaticPreview, PreviewError, startPreview } from "./preview-server.js";
import { type RolePrompt, runRole } from "./roles.js";
import { viewsOf } from "./screen-mocks.js";
import {
  readsTheSame,
  type StatePreview,
  type StatePreviewContext,
  showsSomething,
  writeStatePreview,
} from "./state-preview.js";
import { DESIGN_DIRECTION_HEADING } from "./ui-skills.js";
import { writingGuide } from "./writing-guide.js";

/** Most problems the design reviewer may report for one chunk; the worst first. */
export const MAX_DESIGN_PROBLEMS = 6;

/** Most design references shown to the reviewer next to the screenshots. */
export const MAX_REVIEW_REFERENCES = 3;

/** One problem the design reviewer saw in the screenshots. */
export const DesignProblemSchema = z.strictObject({
  /** The element or area, as a person would point at it ("the score card", "the header on the phone screenshot"). */
  where: z.string().trim().min(1).max(200),
  problem: z.string().trim().min(1).max(500),
  /** The specific change, in the design system's terms: which token, size, spacing or layout to use. */
  fix: z.string().trim().min(1).max(500),
  /** `major`: a careful designer would send the chunk back for it. `minor`: polish. */
  severity: z.enum(["major", "minor"]),
  /** For a state opened on its own: true when the throwaway page around the chunk's parts causes it, not those parts. */
  isFromThrowawayPage: z.boolean().optional(),
});
export type DesignProblem = z.infer<typeof DesignProblemSchema>;

/** The design reviewer's verdict on one chunk's screenshots. */
export const DesignReviewSchema = z.strictObject({
  /** One or two sentences on how the screen looks, for the user. */
  summary: z.string().trim().min(1).max(600),
  problems: z.array(DesignProblemSchema).max(MAX_DESIGN_PROBLEMS),
});
export type DesignReview = z.infer<typeof DesignReviewSchema>;

/** One part of the screen (a drawing and its layers count as several), compared at one width. */
const PartCheckSchema = z.strictObject({
  part: z.string().trim().min(1).max(120),
  /** Where it is in the approved picture, what it touches, and what is in front of and behind it. */
  approved: z.string().trim().min(1).max(300),
  /** The same in the screenshot, as it looks, not as it was meant. */
  here: z.string().trim().min(1).max(300),
  isRight: z.boolean(),
});

/** Most parts a thorough review compares at one width. */
const MAX_PARTS = 10;

/** A thorough review: each width part by part, then what is wrong. */
const ThoroughDesignReviewSchema = z
  .strictObject({
    widths: z
      .array(
        z.strictObject({ width: z.string().trim().min(1).max(60), parts: z.array(PartCheckSchema).max(MAX_PARTS) }),
      )
      .max(4),
    ...DesignReviewSchema.shape,
  })
  .transform(({ summary, problems }) => ({ summary, problems }));

/** Input to the design review prompt. */
export interface DesignReviewInput {
  /** The HLD's design direction and design system, as Markdown. */
  direction: string;
  chunk: Pick<PlanChunk, "title" | "intent">;
  laterChunks: readonly Pick<PlanChunk, "title" | "intent">[];
  /** What the screenshots are, in the order the images are attached. */
  images: readonly string[];
  /** What the automatic checks already found, so the reviewer doesn't repeat it. */
  automatic: readonly string[];
  /** On a second look: what the first one sent back, which the chunk has been changed for since. */
  sentBack?: readonly string[];
  /** On a second look: ask about those alone, for pages where anything else would be guesswork. */
  onlySentBack?: boolean;
}

/** Has the planner look at a chunk's screenshots, as a designer would, against the HLD's design direction. */
export const designReviewPrompt: RolePrompt<DesignReviewInput, DesignReview> = {
  role: "planner",
  name: "design_review",
  system:
    "You are the design reviewer in LarkCode, a coding harness that builds software in small reviewed chunks. You " +
    "see screenshots of the user interface just after one chunk was written, and send back what a careful product " +
    "designer would not let through, so the chunker can fix it before the user sees it.\n\n" +
    "Judge the screenshots against the design direction and design system below, and the design skills you have: " +
    "visual hierarchy (one clear primary action, what matters most stands out), spacing rhythm and alignment, the " +
    "type scale and weights, use of the palette and the kit's components, consistency, empty and error states, " +
    "and whether it looks distinctive and finished rather than like a generic generated page. When the " +
    "direction has screen mocks (HTML pages in mock blocks), the finished screens must look the same: any " +
    "visible difference in layout, spacing, type, colour or wording that isn't real data (names, numbers and topics in a mock are samples, and a field it shows filled in starts empty) or a part still to come is major, and its fix is the mock's own " +
    "value. Never ask for anything the mock doesn't show. When " +
    "design references are attached, compare the look with them.\n" +
    "- Look closely at every icon and illustration. A drawing that doesn't read as its subject, has parts that are " +
    "detached, misplaced or cut off, or clashes in style with the rest is major. Fix it by simplifying it, using an " +
    "icon library or removing it, never by adding detail.\n" +
    "- Whatever the user has to find, press or avoid must be in plain sight in every state where it matters. When it is " +
    "covered by something, cut off, or barely differs from what is behind it, that is major.\n" +
    "- Judge only what this chunk built. Later chunks add or restyle the parts listed under them: never ask for those, " +
    "even when this chunk's shared styles made an old part look half done.\n" +
    "- A screen or part that a later chunk removes or replaces only has to stay usable: report it when it can't be " +
    "read or used, never for how it looks.\n" +
    "- The user accepted the page as it was before this chunk, and may have changed it by hand to differ from the " +
    "mock. When you have screenshots of it, never report anything that already looked that way in them, nor new parts " +
    "that follow a change seen there, unless restyling it is what this chunk is for.\n" +
    "- Each problem names where it is, what is wrong, and the specific fix in the design system's terms (which " +
    "token, size, spacing or layout), so it can be fixed without seeing the screenshot.\n" +
    "- major: a problem a careful designer would send the chunk back for (broken or cramped layout, unreadable " +
    "text, no hierarchy, off-palette or off-scale styles, clashing with the direction). minor: polish.\n" +
    "- A mock shows its screen at one width. At another width the screen may be laid out anew, but it is still the same " +
    "picture: the same parts, what stands in front of what and against which background, and what touches what. " +
    "Compare those with the mock part by part, from the back to the front, before you say a width is right.\n" +
    "- A screenshot of a state opened on its own shows only the parts this chunk built, on a throwaway page with " +
    "made-up data. What is missing around or beside them is in the real app: never report it. Judge how the parts that " +
    "are there look, next to the same parts of a mock, if one shows that very state. A gap, an edge or a bare area where " +
    "the app has something else, or a picture that shows another state than its name says, comes from that page too. If " +
    "you report something that may, set `isFromThrowawayPage`.\n" +
    "- Skip what the automatic checks already found. Return no problems when the screen is right.\n" +
    `- At most ${MAX_DESIGN_PROBLEMS} problems, the worst first.\n\n` +
    writingGuide("code"),
  schema: DesignReviewSchema,
  render: ({ direction, chunk, laterChunks, images, automatic, sentBack = [], onlySentBack = false }) => [
    {
      role: "user",
      content: [
        `Design direction:\n${direction}`,
        `This chunk: ${chunk.title}\nIntent: ${chunk.intent}`,
        laterChunks.length === 0
          ? "This is the last chunk of the plan."
          : `Later chunks (not built yet):\n${laterChunks.map((c) => `- ${c.title}: ${c.intent}`).join("\n")}`,
        automatic.length === 0
          ? "The automatic checks found nothing."
          : `The automatic checks already found:\n${automatic.map((issue) => `- ${issue}`).join("\n")}`,
        ...(sentBack.length === 0
          ? []
          : [
              "This is your second look. The chunk was changed after these were sent back:\n" +
                `${sentBack.map((issue) => `- ${issue}`).join("\n")}\n` +
                "Check each one in the new screenshots, at every width. Report the ones that are still wrong" +
                (onlySentBack ? "; nothing else." : ", and anything the changes broke; nothing else."),
            ]),
        `The attached images, in order:\n${images.map((image, i) => `${i + 1}. ${image}`).join("\n")}`,
      ].join("\n\n"),
    },
  ],
};

/** `designReviewPrompt`, but the reviewer has to go through each screenshot part by part before it judges. */
export const thoroughDesignReviewPrompt: RolePrompt<DesignReviewInput, DesignReview> = {
  ...designReviewPrompt,
  system:
    `${designReviewPrompt.system}\n\n` +
    "Fill in `widths` first, one entry for each screenshot of the finished page. Go through what this chunk built from " +
    "the back to the front and from top to bottom: background, panels and sections, each drawing, table, chart or list, " +
    "its labels, then the controls. For " +
    "each, say where the approved picture (the mock, or the direction's words) has it and what it touches, then what " +
    "the screenshot really shows: is it whole, in proportion, unstretched, not cut off with a hard edge, not covered " +
    "by something else, and still together with what it belongs to (a label with its field, a heading with its " +
    "section, an axis with its chart, a shadow with what casts it)? When parts of one picture have come apart, or keep getting in each other's " +
    "way, report it once, with one fix for the picture as a whole. On a narrow screen that is each group (a " +
    "drawing with its parts and label, a field with its label and hint) kept whole and large enough to use, and the " +
    "groups moved closer together, not everything shrunk. The narrow screen goes wrong most often, and being " +
    "right on the wide one says nothing about it. Also count the pieces of each drawing, and the columns, entries or " +
    "controls of each group, against the approved one's: a missing piece is easy to overlook. Every part that isn't right is also a problem.",
  schema: ThoroughDesignReviewSchema,
};

/** Most parts the reviewer goes through at one width before it says which version is better. */
const MAX_COMPARED_PARTS = 16;

/** Input to the prompt that compares the page before and after the last fixes. */
interface DesignCompareInput {
  direction: string;
  images: readonly string[];
}

/** One part of the picture, each text and drawing on its own, in the two versions. */
const PartInBothSchema = z.strictObject({
  part: z.string().trim().min(1).max(120),
  before: z.string().trim().min(1).max(200),
  after: z.string().trim().min(1).max(200),
});

const DesignCompareSchema = z.strictObject({
  widths: z
    .array(
      z.strictObject({
        width: z.string().trim().min(1).max(60),
        parts: z.array(PartInBothSchema).max(MAX_COMPARED_PARTS),
        why: z.string().trim().min(1).max(800),
      }),
    )
    .max(4),
  keep: z.enum(["before", "after"]),
  /** What the changes made worse, each with its fix. */
  spoiled: z.array(z.string().trim().min(1).max(500)).max(MAX_DESIGN_PROBLEMS),
  /** What the version to keep still gets wrong, for the user: no fix follows. */
  stillWrong: z.array(z.string().trim().min(1).max(300)).max(MAX_DESIGN_PROBLEMS).default([]),
});

/** Has the planner say whether the last fixes, which no review follows, made the page worse. */
const designComparePrompt: RolePrompt<DesignCompareInput, z.infer<typeof DesignCompareSchema>> = {
  role: "planner",
  name: "design_compare",
  system:
    "You are the design reviewer in LarkCode, a coding harness that builds software in small reviewed chunks. The page " +
    "you see was changed to fix what a review found, and the user gets one of the two versions. Fixing one part often " +
    "spoils another, or takes apart things that belong together.\n\n" +
    "For each width, first go through the approved picture's parts: every text, label, control, table, chart and drawing, and the " +
    "background. Say in `parts` how each looks before and after, from the two screenshots and not from what you " +
    "expect: there or gone, whole, covered, its size and place. Then compare both versions with the approved picture as a whole: the same parts, whole and in " +
    "proportion, on the right background, everything together with what it belongs to (labels, " +
    "shadows, headings), and nothing covered or squeezed. Say in `why` what each version gets wrong and " +
    "which one is closer. Then give `keep`: `before` when the changes made the page worse overall at any width " +
    "without making up for it, otherwise `after`. A part of the approved picture that the changes hid or took out is " +
    "worse than one in slightly the wrong place. In `spoiled`, list what the changes made worse, each with where it is " +
    "and the specific fix that keeps what they did right; nothing that was already wrong before them. In `stillWrong`, " +
    "list what the version you keep still gets clearly wrong next to the approved picture, also when both versions do: " +
    "a missing or doubled part, a drawing at the wrong size, an empty or bare area. The user reads those, so say in " +
    "plain words what to look at and at which width.",
  schema: DesignCompareSchema,
  render: ({ direction, images }) => [
    {
      role: "user",
      content:
        `Design direction:\n${direction}\n\n` +
        `The attached images, in order:\n${images.map((image, i) => `${i + 1}. ${image}`).join("\n")}`,
    },
  ],
};

/** The HLD's design direction section from `spec.md`, or "" when it has none. */
export function designDirectionOf(spec: string): string {
  const lines = spec.split("\n");
  const start = lines.findIndex((line) => isHeading(line, DESIGN_DIRECTION_HEADING));
  if (start === -1) return "";
  const end = lines.findIndex((line, i) => i > start && /^## /.test(line));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
}

/**
 * The window sizes a UI is checked at: those of the views the HLD says it supports. One that doesn't say is checked on
 * a phone as well as a desktop, unless it describes a desktop app.
 */
export function viewportsFor(spec: string): Viewport[] {
  const views: readonly string[] = viewsOf(spec);
  const supported = VIEWPORTS.filter(({ name }) => views.includes(name));
  if (supported.length > 0) return supported;
  const isDesktopApp = /\b(?:electron|tauri|desktop app(?:lication)?s?)\b/i.test(spec);
  if (isDesktopApp) return [DESKTOP_VIEWPORT];
  return /\b(?:tablets?|ipads?)\b/i.test(spec) ? [...VIEWPORTS] : [DESKTOP_VIEWPORT, MOBILE_VIEWPORT];
}

/** What reviewing a chunk's design needs, besides the chunk. */
export interface DesignReviewContext {
  /** The model that looks at the screenshots (the planner's); unset to only compare the page with the mocks. */
  reviewer: ModelProvider | undefined;
  git: GitHelper;
  /** The project when the task began. */
  startSha: string;
  /** The HLD's screen mocks, which the page is measured against. */
  mocks: readonly SpecMock[];
  /** Opens and screenshots the page; without one only the source checks run. */
  renderPage: PageRenderer | undefined;
  /** The worktree the chunk was checked in, where its preview runs. */
  worktree: CheckWorktree;
  /** The environment the preview's dev server runs with, already scrubbed of credentials. */
  env: Readonly<Record<string, string>>;
  spec: string;
  design: DesignFile;
  referenceImages: readonly MessageImage[];
  /** The preview the config sets; without one LarkCode looks for a static `index.html`. */
  preview: Preview | undefined;
  /** Draws the screens of a program with a window of its own, whose pictures are looked at instead of a page. */
  pictures?: Command;
  /**
   * `thorough` (with the lean start) also compares where things are on the page with the mock, sends back the
   * reviewer's minor problems too, and has the reviewer look again after the fixes. Default `standard`.
   */
  depth?: "standard" | "thorough";
  /** The pages as they were before the chunk, when they were opened ahead (see `openEarlierPages`). */
  earlierPages?: Promise<EarlierCaptures>;
  /** The pictures as they were before the chunk, when they were drawn ahead (see `drawEarlierPictures`). */
  earlierPictures?: Promise<readonly Picture[]>;
  signal?: AbortSignal;
}

/** A chunk whose design is reviewed: its commit, the files it wrote, its plan entry and what comes after it. */
export interface ReviewedChunk {
  sha: string;
  files: readonly { path: string; content: string }[];
  chunk: PlanChunk;
  laterChunks: readonly PlanChunk[];
  /**
   * Tells which of the page's texts, at a commit of this chunk, a later chunk is there to style (see
   * `textsForLater`); differences on those aren't this chunk's to fix. Unset: none are.
   */
  textsForLater?: (sha: string) => Promise<(text: string) => boolean>;
  /** The project before the chunk, whose look is the user's to change: the review never asks to undo it. */
  before: {
    sha: string;
    hasWebUi: boolean;
    /** The project when the task began, when it already had a web UI by then. */
    startSha: string | undefined;
    /**
     * The colours that are the project's already: when the task keeps its look, those of the chunk's files and of every
     * stylesheet before the chunk, otherwise those that came into the chunk's files during the task.
     */
    colors: readonly string[];
  };
}

/**
 * Reviews the design of a chunk that changes a web UI and returns what the chunker should fix (empty when nothing):
 * colours outside the design system's palette in the files it wrote; then, with a page renderer, the page's
 * automatic checks at each viewport (see `auditIssues`) and the reviewer model's major problems with the
 * screenshots, with the elements that differ from the screen's mock. Without a reviewer model, only the mock's
 * differences count. A page that can't be opened, or a model that can't read images, leaves those out with a note: the
 * review never stops a chunk.
 */
export async function reviewChunkDesign(
  context: DesignReviewContext,
  reviewed: ReviewedChunk,
): Promise<ChunkDesignReview> {
  const { reviewer, renderPage, design } = context;
  const isThorough = context.depth === "thorough";
  const sourceIssues =
    reviewer === undefined
      ? []
      : offPaletteIssues(reviewed.files, design.system, [
          ...context.mocks.map((mock) => mock.html),
          ...reviewed.before.colors,
        ]);
  const codeOnly = { issues: sourceIssues, remaining: async () => [], spoiled: async () => [] };
  if (!renderPage) return codeOnly;
  const opened = await capturePreview(context, renderPage, reviewed.sha);
  if (opened.length === 0) return codeOnly;
  const mocks = await renderedMocks(context, renderPage);

  let earlierCaptures: Promise<EarlierCaptures> | undefined;
  const earlierPages = () => {
    earlierCaptures ??= context.earlierPages ?? captureEarlierPages(context, renderPage, reviewed.before);
    return earlierCaptures;
  };
  /** What differs from the mocks because of the chunk. The page before it is only opened when something differs. */
  const newDifferences = async (pages: readonly PageCapture[], sha: string) => {
    const isForLater = await reviewed.textsForLater?.(sha);
    const compare = (earlier: EarlierCaptures) =>
      // A state's own page has other data and less around it than its mock, so its places and sizes prove nothing.
      pages.filter(isFirstPage).flatMap((page) => {
        const shown = mockShownBy(page, mocks);
        const pagesBefore = {
          before: sameWidth(earlier.before, page),
          start: sameWidth(earlier.start, page),
          isForLater,
        };
        return [
          ...mockDifferences(page, shown, pagesBefore),
          ...(isThorough ? placementDifferences(page, shown, pagesBefore) : []),
        ];
      });
    return compare(NO_EARLIER_PAGES).length === 0 ? [] : compare(await earlierPages());
  };
  const spoiled = async () => [];
  const hidden =
    isThorough && reviewer !== undefined
      ? await hiddenStates({ ...context, reviewer }, renderPage, {
          reviewed,
          opened,
          mocks,
          before: (await earlierPages()).before,
        })
      : undefined;
  const captures = hidden?.captures ?? opened;
  /** Opens the same pages again at a fix's commit. */
  const captureAgain = async (sha: string) => {
    if (hidden === undefined) return capturePreview(context, renderPage, sha);
    const shown = await captureStates(context, renderPage, sha, hidden.preview);
    return [...(hidden.withFirstPage ? await capturePreview(context, renderPage, sha) : []), ...shown];
  };
  const measureAgain = async (sha: string) =>
    mocks.length === 0 ? [] : newDifferences(await capturePreview(context, renderPage, sha), sha);

  noteUnseenMocks(context.spec, reviewed.chunk, captures, mocks);
  const differences = await newDifferences(captures, reviewed.sha);
  if (reviewer === undefined) return { issues: differences, remaining: measureAgain, spoiled };
  // The reviewer has to see what was already there, or it would ask to undo the user's own changes.
  const { before: allBefore, start } = await earlierPages();
  const before = hidden === undefined || hidden.withFirstPage ? allBefore : [];
  // A new look replaces what the pages showed when the task began; a task that keeps the look keeps that too.
  const accepted = design.isContinued
    ? allBefore
    : allBefore.map((page) => ({ ...page, audit: withoutApproved(page.audit, start) }));
  const approved = [...mocks.map((mock) => mock.capture), ...accepted];
  const system = withColors(design.system, reviewed.before.colors);
  const auditOf = (pages: readonly PageCapture[]) =>
    pages.flatMap((capture) =>
      onItsPage(
        capture,
        auditIssues({ ...withoutPageErrors(capture), audit: withoutApproved(capture.audit, approved) }, system),
      ),
    );
  const automatic = [...differences, ...sourceIssues, ...auditOf(captures)];
  const look = { ...context, reviewer };
  const looked = await lookAtScreenshots(look, reviewed, { captures, mocks, earlier: before, automatic });
  const issues = [...automatic, ...looked];
  if (!isThorough) return { issues, remaining: measureAgain, spoiled };
  if (hidden !== undefined) {
    // The second look asks only whether the first one's problems are gone, and there is no third: more rounds argued
    // over what the made-up page left out.
    const unfixed = async (sha: string) => {
      const pages = await captureAgain(sha);
      const broken = newIssues(auditOf(pages), automatic);
      if (looked.length === 0 || pages.length === 0) return broken;
      const seen = { mocks, earlier: [], automatic: broken, sentBack: looked, onlySentBack: true };
      return [
        ...broken,
        ...(await lookAtScreenshots(look, reviewed, { ...seen, captures: withProblems(pages, looked) })),
      ];
    };
    return { issues, remaining: unfixed, spoiled, isOfThrowawayPage: true };
  }
  let last: { pages: readonly PageCapture[]; found: readonly string[] } = { pages: captures, found: automatic };
  const lookAgain = async (sha: string) => {
    const pages = await captureAgain(sha);
    if (pages.length === 0) return [];
    const found = [...(await newDifferences(pages, sha)), ...auditOf(pages)];
    last = { pages, found };
    const seen = { captures: pages, mocks, earlier: before, automatic: found, sentBack: issues };
    return [...found, ...(await lookAtScreenshots(look, reviewed, seen))];
  };
  const spoiledSinceLook = async (sha: string) => {
    const after = await captureAgain(sha);
    if (after.length === 0) return [];
    const [different, seen] = await Promise.all([
      newDifferences(after, sha),
      spoiledBetween(look, { before: last.pages, after, mocks }),
    ]);
    return [...newIssues([...different, ...auditOf(after)], last.found), ...seen];
  };
  return { issues, remaining: lookAgain, spoiled: spoiledSinceLook };
}

/** The `pages` whose state one of `problems` names, or all of them when none is named. */
function withProblems(pages: readonly PageCapture[], problems: readonly string[]): readonly PageCapture[] {
  const named = pages.filter(({ state }) => state !== undefined && problems.some((problem) => problem.includes(state)));
  return named.length > 0 ? named : pages;
}

/** The measured `issues` that say something `known` didn't. The same thing measured a little differently isn't new. */
export function newIssues(issues: readonly string[], known: readonly string[]): string[] {
  const linesOf = (issue: string) => issue.split("\n").map((line) => line.replace(/-?\d+(?:\.\d+)?/g, "#"));
  const seen = new Set(known.flatMap(linesOf));
  return issues.filter((issue) => linesOf(issue).some((line) => !seen.has(line)));
}

/** Tells the user which mocked screens this chunk builds that the opened page didn't show, so weren't measured. */
function noteUnseenMocks(
  spec: string,
  chunk: PlanChunk,
  captures: readonly PageCapture[],
  mocks: readonly MockCapture[],
): void {
  const unseen = unseenMocks(spec, chunk, captures, mocks);
  if (unseen.length === 0) return;
  narrate(
    t`The page I opened doesn't show ${unseen.map((screen) => `“${screen}”`).join(t` or `)}, so that part of the chunk wasn't measured against its mock. Compare it yourself when you try the chunk.`,
  );
}

/** The names of the mocked screens `chunk` builds that none of `captures` shows. */
function unseenMocks(
  spec: string,
  chunk: PlanChunk,
  captures: readonly PageCapture[],
  mocks: readonly MockCapture[],
): string[] {
  if (mocks.length === 0) return [];
  const all = mocksOf(spec);
  const seen = new Set(captures.map((capture) => mockShownBy(capture, mocks)?.mock.screen));
  const unseen = (splitDesignCode(spec, chunk).neededMocks ?? [])
    .map((number) => all[number - 1]?.screen ?? "")
    .filter((screen) => screen !== "" && !seen.has(screen));
  return [...new Set(unseen)];
}

/** What a design review found. */
export interface ChunkDesignReview {
  issues: string[];
  /**
   * Measures the page again at a fix's commit: where it still differs from its mock because of the chunk. A thorough
   * review has the reviewer look again too.
   */
  remaining: (sha: string) => Promise<string[]>;
  /**
   * What fixes at `sha` made worse on the page since it was last looked at, when no other look follows them; empty when
   * the page is no worse for them. Only a thorough review compares them.
   */
  spoiled: (sha: string) => Promise<string[]>;
  /** Set when a page LarkCode made up was looked at (see `StatePreview`), which the chunker can't find in the project. */
  isOfThrowawayPage?: true;
}

/** `capture` without the errors its page logged when LarkCode made that page up: they are most likely that page's own. */
function withoutPageErrors(capture: PageCapture): PageCapture {
  return isFirstPage(capture) ? capture : { ...capture, consoleErrors: [] };
}

function sameWidth(captures: readonly PageCapture[], capture: PageCapture): PageCapture | undefined {
  return captures.find((c) => c.viewport.name === capture.viewport.name && c.state === capture.state);
}

function isFirstPage(capture: PageCapture): boolean {
  return capture.state === undefined;
}

/** `issues` with the state they were found in, for a page of a `StatePreview`. */
function onItsPage(capture: PageCapture, issues: readonly string[]): string[] {
  return issues.map((issue) => (capture.state === undefined ? issue : `In the state “${capture.state}”: ${issue}`));
}

/** Pages with states of the chunk's screens that the project's first page doesn't show. */
interface HiddenStates {
  preview: StatePreview;
  captures: PageCapture[];
  /** Whether the first page belongs to the review too: it changed as well. */
  withFirstPage: boolean;
}

/**
 * When the first page reads as it did before the chunk, or doesn't show a mocked screen the chunk builds, has the model
 * write a preview of what is missing and opens it. Without this, the review of a screen behind a match or a sign-in
 * looked at an unchanged home page and found nothing. Undefined when there is nothing to show or it can't be shown.
 */
async function hiddenStates(
  context: DesignReviewContext & { reviewer: ModelProvider },
  renderPage: PageRenderer,
  {
    reviewed,
    opened,
    mocks,
    before,
  }: {
    reviewed: ReviewedChunk;
    opened: readonly PageCapture[];
    mocks: readonly MockCapture[];
    before: readonly PageCapture[];
  },
): Promise<HiddenStates | undefined> {
  const { git, reviewer, signal } = context;
  const isUnchanged = readsTheSame(opened, before);
  if (!isUnchanged && unseenMocks(context.spec, reviewed.chunk, opened, mocks).length === 0) return undefined;
  const { sha, chunk, files } = reviewed;
  const address = context.preview?.url ?? "index.html";
  try {
    const states = await trackActivity(t`Preparing the screens the first page doesn't show`, () =>
      openStates(context, renderPage, { writer: reviewer, git, sha, chunk, files, address, signal }),
    );
    if (states === undefined) return undefined;
    const { preview, captures } = states;
    return { preview, captures: isUnchanged ? captures : [...opened, ...captures], withFirstPage: !isUnchanged };
  } catch (err) {
    if (signal?.aborted) throw err;
    narrate(
      t`I couldn't show the screens this chunk adds, so the design review only saw the first page: ${reason(err)}`,
    );
    return undefined;
  }
}

/** Has the model write a preview and opens it, once more when it shows nothing; undefined when there is nothing to show. */
export async function openStates(
  context: DesignReviewContext,
  renderPage: PageRenderer,
  writing: StatePreviewContext,
): Promise<{ preview: StatePreview; captures: PageCapture[] } | undefined> {
  let preview = await writeStatePreview(writing);
  for (let attempt = 1; preview !== undefined; attempt++) {
    const all = (await openPreview(context, renderPage, writing.sha, preview)) ?? [];
    const captures = all.filter(showsSomething);
    if (captures.length > 0) return { preview, captures };
    if (attempt === 2) break;
    const errors = [...new Set(all.flatMap((capture) => capture.consoleErrors))].slice(0, 5);
    preview = await writeStatePreview(writing, {
      files: preview.files,
      errors: errors.length > 0 ? errors : ["The page was blank or not found."],
    });
  }
  return undefined;
}

/** A preview's pages with the chunk at `sha`, but for those that no longer show anything; empty when none can open. */
export async function captureStates(
  context: DesignReviewContext,
  renderPage: PageRenderer,
  sha: string,
  preview: StatePreview,
): Promise<PageCapture[]> {
  try {
    return ((await openPreview(context, renderPage, sha, preview)) ?? []).filter(showsSomething);
  } catch (err) {
    if (context.signal?.aborted) throw err;
    return [];
  }
}

/** The page before the chunk and when the task began, at each viewport; empty when there was none or it can't open. */
export interface EarlierCaptures {
  before: readonly PageCapture[];
  start: readonly PageCapture[];
}
const NO_EARLIER_PAGES: EarlierCaptures = { before: [], start: [] };

/**
 * Opens the pages as they were before a chunk while it is still being written, in a worktree of their own: otherwise
 * the review waits for them, and for the dependencies of each to be installed. Undefined when it won't need them.
 */
export function openEarlierPages(
  context: DesignReviewContext,
  before: ReviewedChunk["before"],
): Promise<EarlierCaptures> | undefined {
  const { renderPage, reviewer } = context;
  if (!renderPage || !reviewer || !before.hasWebUi || context.pictures) return undefined;
  const worktree = context.worktree.another();
  return captureEarlierPages({ ...context, worktree }, renderPage, before).finally(() => worktree.dispose());
}

async function captureEarlierPages(
  context: DesignReviewContext,
  renderPage: PageRenderer,
  { sha, hasWebUi, startSha }: ReviewedChunk["before"],
): Promise<EarlierCaptures> {
  if (!hasWebUi) return NO_EARLIER_PAGES;
  try {
    const before = (await openPreview(context, renderPage, sha)) ?? [];
    if (startSha === undefined) return { before, start: [] };
    return { before, start: startSha === sha ? before : ((await openPreview(context, renderPage, startSha)) ?? []) };
  } catch (err) {
    if (context.signal?.aborted) throw err;
    narrate(
      t`I couldn't open the page as it was before this chunk, so the design review may mention things that were already there: ${reason(err)}`,
    );
    return NO_EARLIER_PAGES;
  }
}

/** The HLD's mocks, rendered to compare the page with; none when they can't be. */
export async function renderedMocks(context: DesignReviewContext, renderPage: PageRenderer): Promise<MockCapture[]> {
  if (context.mocks.length === 0) return [];
  try {
    return await trackActivity(t`Measuring the design's mocks`, () =>
      captureMocks(renderPage, context.mocks, { viewports: viewportsFor(context.spec), signal: context.signal }),
    );
  } catch (err) {
    if (context.signal?.aborted) throw err;
    narrate(t`I couldn't open the HLD's mocks, so the page wasn't measured against them: ${reason(err)}`);
    return [];
  }
}

/** Opens the chunk's preview in the worktree and captures it at each viewport; empty, with a note, when it can't. */
async function capturePreview(
  context: DesignReviewContext,
  renderPage: PageRenderer,
  sha: string,
): Promise<PageCapture[]> {
  try {
    const captures = await openPreview(context, renderPage, sha);
    if (captures !== undefined) return captures;
    narrate(
      t`The design review checked the code only: LarkCode doesn't know how to open this UI. Set a preview command and URL in Settings (or \`checks.preview\` in the project's config.json) to have it screenshotted.`,
    );
    return [];
  } catch (err) {
    if (context.signal?.aborted) throw err;
    narrate(t`I couldn't open the page to screenshot it, so the design review checked the code only: ${reason(err)}`);
    return [];
  }
}

/** Captures the project's page at `sha`, or those of `states`, at each viewport; undefined when LarkCode doesn't know how to open it. */
export async function openPreview(
  context: DesignReviewContext,
  renderPage: PageRenderer,
  sha: string,
  states?: StatePreview,
): Promise<PageCapture[] | undefined> {
  const shownSha =
    states === undefined
      ? sha
      : await context.git.commitFiles({ base: sha, files: states.files, message: "LarkCode: preview" });
  const projectDir = await context.worktree.prepare(shownSha);
  const preview = context.preview ?? (await detectStaticPreview(projectDir));
  if (!preview) return undefined;
  return trackActivity(t`Opening the page and taking screenshots`, async () => {
    const running = await startPreview(preview, { projectDir, env: context.env, signal: context.signal });
    try {
      const capture = (url: string) =>
        renderPage.capture(url, {
          viewports: viewportsFor(context.spec),
          script: PAGE_AUDIT_SCRIPT,
          folder: projectDir,
          signal: context.signal,
        });
      if (states === undefined) return await capture(running.url);
      const pages: PageCapture[] = [];
      for (const { name, path } of states.states) {
        const captured = await capture(new URL(path, running.url).href);
        pages.push(...captured.map((page) => ({ ...page, state: name })));
      }
      return pages;
    } finally {
      await running.stop();
    }
  });
}

function inState({ state }: PageCapture): string {
  return state === undefined ? "" : t` in the state “${state}”`;
}

function reason(err: unknown): string {
  return err instanceof PreviewError ? err.message : errorMessage(err);
}

/**
 * The problems the reviewer model has with the screenshots, empty when it found none or couldn't look: the major ones,
 * and on a thorough review's first look the minor ones too, which are often what a mock and the page differ in.
 */
async function lookAtScreenshots(
  context: DesignReviewContext & { reviewer: ModelProvider },
  reviewed: ReviewedChunk,
  seen: {
    captures: readonly PageCapture[];
    mocks: readonly MockCapture[];
    earlier: readonly PageCapture[];
    automatic: readonly string[];
    sentBack?: readonly string[];
    onlySentBack?: boolean;
  },
): Promise<string[]> {
  const { captures, mocks, earlier, automatic, sentBack, onlySentBack } = seen;
  const shown = [...new Set(captures.map((capture) => mockShownBy(capture, mocks)))].filter((m) => m !== undefined);
  const references = context.referenceImages.slice(-MAX_REVIEW_REFERENCES);
  const direction = directionFor(context);
  try {
    const { value } = await trackActivity(t`Reviewing the design`, () =>
      runRole(
        context.reviewer,
        context.depth === "thorough" ? thoroughDesignReviewPrompt : designReviewPrompt,
        {
          direction,
          chunk: reviewed.chunk,
          laterChunks: reviewed.laterChunks,
          images: [
            ...captures.map(
              (c) =>
                `Screenshot ${c.state === undefined ? "" : `of the state “${c.state}”, opened on its own with made-up data, `}at the ${c.viewport.name} width (${c.viewport.width}px)`,
            ),
            ...earlier.map((c) => `The page before this chunk, at the ${c.viewport.name} width`),
            ...shown.map((m) => `The approved mock “${m.mock.screen}” at the ${m.capture.viewport.name} width`),
            ...references.map(() => `A design reference the user gave`),
          ],
          automatic,
          sentBack,
          onlySentBack,
        },
        {
          signal: context.signal,
          images: [
            ...[...captures, ...earlier, ...shown.map((m) => m.capture)].map((c) => c.screenshot),
            ...references,
          ],
        },
      ),
    );
    const sendsMinor = context.depth === "thorough" && sentBack === undefined;
    const showsStates = !captures.every(isFirstPage);
    const problems = value.problems.filter(
      (p) => (sendsMinor || p.severity === "major") && !(showsStates && p.isFromThrowawayPage),
    );
    narrate(t`Design review: ${value.summary}`);
    return problems.map((p) => t`Design review, ${p.where}: ${p.problem} Fix: ${p.fix}`);
  } catch (err) {
    if (context.signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    narrateOpen(
      t`The design reviewer couldn't look at the screenshots (${err.message.split("\n")[0]}), so only the automatic checks ran. Choose a planner model that reads images for the full review.`,
    );
    return [];
  }
}

/**
 * The HLD renders the design system inside its design direction; an edited spec may have dropped it. In a project that
 * keeps its look the HLD has only the parts the task uses, so the whole of it is added: the rest is no mistake either.
 */
export function directionFor({ spec, design }: DesignReviewContext): string {
  const direction = designDirectionOf(spec);
  if (!design.system) return direction || "(none written: judge by the design skills)";
  if (direction === "") return renderDesignSystem(design.system);
  if (!design.isContinued) return direction;
  return `${direction}\n\nThe project's whole design system, which its screens may use:\n\n${renderDesignSystem(design.system)}`;
}

/** What the last fixes spoiled, when the reviewer finds the page worse after them; empty when it can't tell. */
async function spoiledBetween(
  context: DesignReviewContext & { reviewer: ModelProvider },
  { before, after, mocks }: Record<"before" | "after", readonly PageCapture[]> & { mocks: readonly MockCapture[] },
): Promise<string[]> {
  const shown = [...new Set(after.map((capture) => mockShownBy(capture, mocks)))].filter((m) => m !== undefined);
  const { signal } = context;
  try {
    const { value } = await trackActivity(t`Comparing the page before and after the last fixes`, () =>
      runRole(
        context.reviewer,
        designComparePrompt,
        {
          direction: directionFor(context),
          images: [
            ...before.map(
              (c) => `Before the changes${inState(c)}, at the ${c.viewport.name} width (${c.viewport.width}px)`,
            ),
            ...after.map(
              (c) => `After the changes${inState(c)}, at the ${c.viewport.name} width (${c.viewport.width}px)`,
            ),
            ...shown.map((m) => `The approved mock “${m.mock.screen}” at the ${m.capture.viewport.name} width`),
          ],
        },
        { signal, images: [...before, ...after, ...shown.map((m) => m.capture)].map((c) => c.screenshot) },
      ),
    );
    narrate(
      t`I compared the page before and after the last fixes, and it is ${value.keep === "after" ? t`no worse` : t`worse`} for them:\n${value.widths.map(({ width, why }) => `- ${width}: ${why}`).join("\n")}`,
    );
    if (value.keep === "after") {
      if (value.stillWrong.length > 0) {
        narrate(
          t`The rounds of fixes are used up, and this is still different from the approved design, so have a look at it yourself:\n${value.stillWrong.map((problem) => `- ${problem}`).join("\n")}`,
        );
      }
      return [];
    }
    const spoiled = value.spoiled.length > 0 ? value.spoiled : value.widths.map(({ width, why }) => `${width}: ${why}`);
    return spoiled.map((problem) => t`The last fixes made this worse: ${problem}`);
  } catch (err) {
    if (signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    return [];
  }
}
